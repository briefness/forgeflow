/**
 * Compilable Native & Mini-Program Project Scaffold Exporter (`src/core/terminal-exporter.ts`).
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolveFrameworkPlan, type FrontendFrameworkId } from './profiles/framework-catalog.js';
import { buildBrowserHardwareAuthModule } from './profiles/hardware-crypto-template.js';
import { extractApiRouteSnapshot, extractSchemaSnapshot, type TableSchemaInfo } from './iteration-drift.js';
import {
  buildAndroidInteractiveActivity,
  buildSwiftInteractiveView,
  buildTaroInteractiveScreen,
  buildWebInteractiveAppTsx,
  extractDomainScreenContext,
} from './terminal-screen-synthesizer.js';
import { getTerminalProfileSpec, type TerminalFormFactor } from './profiles/terminal-standards.js';

const execFileAsync = promisify(execFile);

export interface TerminalExportFile { path: string; content: string; }
export interface TerminalExportInput {
  projectName: string; slug: string; requirement: string; terminalFormFactor: TerminalFormFactor;
  frontendFramework: Exclude<FrontendFrameworkId, 'auto'>;
  schemaSql?: string; specMd?: string; tokensCss?: string; tables?: Record<string, TableSchemaInfo>; apiRoutes?: string[];
}
export interface TerminalExportBundle {
  terminalFormFactor: TerminalFormFactor; terminalLabel: string; archiveFilename: string; rootDirName: string; files: TerminalExportFile[];
}

const sanitizeSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'forgeflow-app';
const toPascal = (s: string) => s.split(/[^a-zA-Z0-9]+/).filter(Boolean).map((p) => p[0]!.toUpperCase() + p.slice(1).toLowerCase()).join('') || 'ForgeFlowApp';
const json = (v: unknown) => JSON.stringify(v, null, 2);

function mapSqlType(sqlType: string, target: 'ts' | 'swift' | 'kotlin'): string {
  const t = sqlType.toUpperCase();
  if (/INT/.test(t)) return target === 'ts' ? 'number' : target === 'swift' ? 'Int' : 'Long';
  if (/DECIMAL|NUMERIC|DOUBLE|REAL|FLOAT/.test(t)) return target === 'ts' ? 'number' : target === 'swift' ? 'Decimal' : 'Double';
  if (/BOOL/.test(t)) return target === 'ts' ? 'boolean' : target === 'swift' ? 'Bool' : 'Boolean';
  return target === 'ts' ? 'string' : 'String';
}

function buildModels(tables: Record<string, TableSchemaInfo>, lang: 'ts' | 'swift' | 'kotlin', androidPkg = ''): string {
  const entries = Object.entries(tables);
  if (lang === 'ts') {
    if (!entries.length) return 'export interface DomainItem {\n  id: string;\n  title: string;\n  status: string;\n  created_at: string;\n}\n';
    return `${entries.map(([t, info]) => `export interface ${toPascal(t)}Record {\n${Object.entries(info.columns).map(([c, ty]) => `  ${c}: ${mapSqlType(ty, 'ts')};`).join('\n')}\n}`).join('\n\n')}\n`;
  }
  if (lang === 'swift') {
    const body = !entries.length
      ? 'public struct DomainItem: Codable, Identifiable, Sendable {\n  public let id: String\n  public let title: String\n}'
      : entries.map(([t, info]) => `public struct ${toPascal(t)}Record: Codable, Sendable {\n${Object.entries(info.columns).map(([c, ty]) => `  public let ${c}: ${mapSqlType(ty, 'swift')}`).join('\n')}\n}`).join('\n\n');
    return `import Foundation\n\n${body}\n`;
  }
  const body = !entries.length
    ? 'data class DomainItem(val id: String, val title: String, val status: String)'
    : entries.map(([t, info]) => `data class ${toPascal(t)}Record(\n${Object.entries(info.columns).map(([c, ty]) => `  val ${c}: ${mapSqlType(ty, 'kotlin')}`).join(',\n')}\n)`).join('\n\n');
  return `package ${androidPkg}.domain\n\n${body}\n`;
}

function buildMiniProgramFiles(input: TerminalExportInput, pkg: string): TerminalExportFile[] {
  if (input.frontendFramework === 'uniapp-miniprogram') {
    return [
      { path: 'package.json', content: json({ name: `${pkg}-uniapp`, version: '1.0.0', private: true, scripts: { 'dev:mp-weixin': 'uni -p mp-weixin', 'build:mp-weixin': 'uni build -p mp-weixin' }, dependencies: { vue: '^3.5.0', '@dcloudio/uni-app': '^3.0.0-alpha' }, devDependencies: { '@dcloudio/vite-plugin-uni': '^3.0.0-alpha', vite: '^5.4.0' } }) },
      { path: 'vite.config.ts', content: `import { defineConfig } from 'vite';\nimport uni from '@dcloudio/vite-plugin-uni';\nexport default defineConfig({ plugins: [uni()] });\n` },
      { path: 'src/manifest.json', content: json({ name: input.projectName, appid: '', versionName: '1.0.0', versionCode: '100', 'mp-weixin': { appid: 'touristappid', setting: { urlCheck: true, minified: true, es6: true }, usingComponents: true, lazyCodeLoading: 'requiredComponents' } }) },
      { path: 'src/App.vue', content: `<script setup lang="ts">\nimport { onLaunch } from '@dcloudio/uni-app';\nonLaunch(() => {});\n</script>\n<style>\npage { background: #f8fafc; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }\n</style>\n` },
      { path: 'src/pages.json', content: json({ pages: [{ path: 'pages/index/index', style: { navigationStyle: 'custom' } }, { path: 'pages/explore/index', style: { navigationBarTitleText: '发现' } }, { path: 'pages/profile/index', style: { navigationBarTitleText: '我的' } }], subPackages: [{ root: 'subpackages/detail', pages: [{ path: 'index', style: { navigationBarTitleText: '详情' } }] }], lazyCodeLoading: 'requiredComponents', tabBar: { color: '#8c92a4', selectedColor: '#2563eb', backgroundColor: '#ffffff', list: [{ pagePath: 'pages/index/index', text: '首页' }, { pagePath: 'pages/explore/index', text: '发现' }, { pagePath: 'pages/profile/index', text: '我的' }] } }) },
      { path: 'src/services/request.ts', content: `const BASE_URL = import.meta.env.VITE_API_BASE_URL || 'https://api.example.com';\nexport function request<T>(opts: { url: string; method?: 'GET'|'POST'|'PUT'|'DELETE'; data?: Record<string, unknown>; idempotencyKey?: string }): Promise<T> {\n  return new Promise((resolve, reject) => uni.request({\n    url: \`\${BASE_URL}\${opts.url}\`, method: opts.method ?? 'GET', data: opts.data, timeout: 8000,\n    header: { 'Content-Type': 'application/json', 'X-Request-Id': \`req-\${Date.now()}\`, ...(opts.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : {}) },\n    success: (r) => r.statusCode >= 200 && r.statusCode < 300 ? resolve(r.data as T) : reject(new Error(\`HTTP \${r.statusCode}\`)),\n    fail: reject,\n  }));\n}\n` },
      { path: 'src/pages/index/index.vue', content: `<script setup lang="ts">\nimport { onMounted, ref } from 'vue';\nconst statusBarHeight = ref(44), capsuleRightPadding = ref(104);\nonMounted(() => { const s = uni.getSystemInfoSync?.(); if (s?.statusBarHeight) statusBarHeight.value = s.statusBarHeight; const m = uni.getMenuButtonBoundingClientRect?.(); if (m && s?.windowWidth) capsuleRightPadding.value = Math.max(96, s.windowWidth - m.left + 12); });\n</script>\n<template><view class="page" :style="{ paddingTop: statusBarHeight + 'px' }"><view class="nav" :style="{ paddingRight: capsuleRightPadding + 'px' }"><text class="title">${input.projectName}</text></view></view></template>\n` },
      { path: 'src/pages/explore/index.vue', content: `<template><view style="padding: 32rpx"><text style="font-size: 36rpx; font-weight: 600">发现</text></view></template>\n` },
      { path: 'src/pages/profile/index.vue', content: `<template><view style="padding: 32rpx"><text style="font-size: 36rpx; font-weight: 600">我的</text></view></template>\n` },
      { path: 'src/subpackages/detail/index.vue', content: `<template><view style="padding: 32rpx"><text>独立分包详情页（不占用主包 2MB 配额）</text></view></template>\n` },
    ];
  }
  return [
    { path: 'package.json', content: json({ name: `${pkg}-taro-miniprogram`, version: '1.0.0', private: true, scripts: { 'dev:weapp': 'taro build --type weapp --watch', 'build:weapp': 'taro build --type weapp', 'build:alipay': 'taro build --type alipay' }, dependencies: { '@tarojs/components': '^4.0.0', '@tarojs/runtime': '^4.0.0', '@tarojs/taro': '^4.0.0', '@tarojs/plugin-framework-react': '^4.0.0', '@tarojs/plugin-platform-weapp': '^4.0.0', react: '^18.3.0', 'react-dom': '^18.3.0' }, devDependencies: { '@tarojs/cli': '^4.0.0', '@tarojs/webpack5-runner': '^4.0.0', '@types/react': '^18.3.0', typescript: '^5.6.0' } }) },
    { path: 'project.config.json', content: json({ miniprogramRoot: 'dist/', projectname: pkg, description: input.projectName, appid: 'touristappid', setting: { es6: true, enhance: true, minified: true, urlCheck: true, uploadWithSourceMap: false }, compileType: 'miniprogram' }) },
    { path: 'babel.config.js', content: `module.exports = { presets: [['taro', { framework: 'react', ts: true }]] };\n` },
    { path: 'tsconfig.json', content: json({ compilerOptions: { target: 'ES2020', module: 'ESNext', jsx: 'react-jsx', strict: true, moduleResolution: 'bundler', skipLibCheck: true, esModuleInterop: true }, include: ['src', 'config'] }) },
    { path: 'config/index.ts', content: `import { defineConfig } from '@tarojs/cli';\nexport default defineConfig({\n  projectName: ${JSON.stringify(pkg)},\n  date: '2026-01-01',\n  designWidth: 750,\n  deviceRatio: { 640: 2.34 / 2, 750: 1, 828: 1.81 / 2 },\n  sourceRoot: 'src',\n  outputRoot: 'dist',\n  plugins: ['@tarojs/plugin-platform-weapp'],\n  framework: 'react',\n  compiler: 'webpack5',\n  mini: { postcss: { pxtransform: { enable: true, config: {} } } },\n});\n` },
    { path: 'src/app.tsx', content: `import type { PropsWithChildren } from 'react';\nimport './app.scss';\nexport default function App({ children }: PropsWithChildren) { return children; }\n` },
    { path: 'src/app.scss', content: `page { background: #f8fafc; color: #0f172a; min-height: 100dvh; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }\n` },
    { path: 'src/app.config.ts', content: `export default defineAppConfig({\n  pages: ['pages/index/index', 'pages/explore/index', 'pages/profile/index'],\n  subPackages: [{ root: 'subpackages/detail', pages: ['index'] }],\n  lazyCodeLoading: 'requiredComponents',\n  __usePrivacyCheck__: true,\n  window: { navigationStyle: 'custom', backgroundTextStyle: 'dark', navigationBarTitleText: ${JSON.stringify(input.projectName)} },\n  tabBar: { color: '#8c92a4', selectedColor: '#2563eb', backgroundColor: '#ffffff', list: [{ pagePath: 'pages/index/index', text: '首页' }, { pagePath: 'pages/explore/index', text: '服务' }, { pagePath: 'pages/profile/index', text: '我的' }] },\n});\n` },
    { path: 'src/hooks/useCapsuleMetrics.ts', content: `import Taro from '@tarojs/taro';\nimport { useMemo } from 'react';\nexport function useCapsuleMetrics() {\n  return useMemo(() => {\n    try {\n      const sys = Taro.getWindowInfo?.() ?? Taro.getSystemInfoSync();\n      const menu = Taro.getMenuButtonBoundingClientRect();\n      const statusBarHeight = sys.statusBarHeight ?? 44;\n      return { statusBarHeight, navHeight: (menu.top - statusBarHeight) * 2 + menu.height, rightSafePadding: Math.max(98, (sys.windowWidth ?? 390) - menu.left + 12) };\n    } catch { return { statusBarHeight: 44, navHeight: 44, rightSafePadding: 104 }; }\n  }, []);\n}\n` },
    { path: 'src/adapters/wx-request.ts', content: `import Taro from '@tarojs/taro';\nconst API_BASE = process.env.TARO_APP_API_BASE || 'https://api.example.com';\nexport async function wxApiRequest<T>(path: string, opts?: { method?: 'GET'|'POST'|'PUT'|'DELETE'; data?: Record<string, unknown>; idempotencyKey?: string }): Promise<T> {\n  const res = await Taro.request<T>({ url: \`\${API_BASE}\${path}\`, method: opts?.method ?? 'GET', data: opts?.data, timeout: 8000, header: { 'content-type': 'application/json', 'X-Request-Id': \`mp-\${Date.now()}\`, ...(opts?.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : {}) } });\n  if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(\`MiniProgram API error \${res.statusCode}\`);\n  return res.data;\n}\n` },
    { path: 'src/services/wx-auth.ts', content: `import Taro from '@tarojs/taro';\nimport { wxApiRequest } from '../adapters/wx-request';\n\nexport interface WechatSessionResult { token?: string; openIdMasked?: string; }\n\nexport async function loginWithWechatCode(): Promise<WechatSessionResult> {\n  const loginRes = await Taro.login();\n  if (!loginRes.code) throw new Error('WECHAT_LOGIN_CODE_EMPTY');\n  return wxApiRequest<WechatSessionResult>('/api/v1/auth/wechat-login', { method: 'POST', data: { code: loginRes.code } });\n}\n` },
    { path: 'src/components/PrivacyAuthModal.tsx', content: `import { useEffect, useState } from 'react';\nimport { View, Text, Button } from '@tarojs/components';\n\ntype ResolveFn = (payload: { buttonId: string; event: 'agree' | 'disagree' }) => void;\n\nexport function PrivacyAuthModal({ appName }: { appName: string }) {\n  const [visible, setVisible] = useState(false);\n  const [resolver, setResolver] = useState<ResolveFn | null>(null);\n\n  useEffect(() => {\n    const wxApi = (globalThis as { wx?: { onNeedPrivacyAuthorization?: (cb: (resolve: ResolveFn) => void) => void } }).wx;\n    wxApi?.onNeedPrivacyAuthorization?.((resolve) => {\n      setResolver(() => resolve);\n      setVisible(true);\n    });\n  }, []);\n\n  if (!visible) return null;\n  return (\n    <View style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px', zIndex: 999 }}>\n      <View style={{ background: '#ffffff', borderRadius: '16px', padding: '20px', width: '100%' }}>\n        <Text style={{ fontSize: '17px', fontWeight: 600, display: 'block', marginBottom: '8px' }}>隐私保护指引</Text>\n        <Text style={{ fontSize: '13px', color: '#475569', display: 'block', marginBottom: '16px' }}>在使用{appName}相关能力前，请阅读并同意小程序隐私保护指引。</Text>\n        <View style={{ display: 'flex', gap: '10px' }}>\n          <Button style={{ flex: 1 }} onClick={() => { resolver?.({ buttonId: 'privacy-disagree', event: 'disagree' }); setVisible(false); }}>暂不同意</Button>\n          <Button id="privacy-agree" type="primary" style={{ flex: 1 }} openType="agreePrivacyAuthorization" onAgreePrivacyAuthorization={() => { resolver?.({ buttonId: 'privacy-agree', event: 'agree' }); setVisible(false); }}>同意并继续</Button>\n        </View>\n      </View>\n    </View>\n  );\n}\n` },
    { path: 'src/pages/index/index.tsx', content: '' },
    { path: 'src/pages/explore/index.tsx', content: `import { View, Text, Navigator } from '@tarojs/components';\nimport { useCapsuleMetrics } from '../../hooks/useCapsuleMetrics';\nexport default function ExplorePage() {\n  const { statusBarHeight, rightSafePadding } = useCapsuleMetrics();\n  return (\n    <View style={{ paddingTop: \`\${statusBarHeight}px\`, minHeight: '100dvh', padding: '16px' }}>\n      <View style={{ paddingRight: \`\${rightSafePadding}px\`, marginBottom: '16px' }}><Text style={{ fontSize: '20px', fontWeight: 700 }}>服务与发现</Text></View>\n      <Navigator url="/subpackages/detail/index"><View style={{ padding: '14px', borderRadius: '12px', background: '#ffffff' }}><Text>查看独立分包详情 →</Text></View></Navigator>\n    </View>\n  );\n}\n` },
    { path: 'src/pages/profile/index.tsx', content: `import { View, Text, Button } from '@tarojs/components';\nimport { useState } from 'react';\nimport { PrivacyAuthModal } from '../../components/PrivacyAuthModal';\nimport { loginWithWechatCode } from '../../services/wx-auth';\nexport default function ProfilePage() {\n  const [status, setStatus] = useState('未登录（游客可正常浏览）');\n  const handleLogin = async () => {\n    try { await loginWithWechatCode(); setStatus('已通过微信安全登录'); }\n    catch { setStatus('请先配置后端 /api/v1/auth/wechat-login'); }\n  };\n  return (\n    <View style={{ minHeight: '100dvh', padding: '24px 16px' }}>\n      <Text style={{ fontSize: '20px', fontWeight: 700, display: 'block', marginBottom: '12px' }}>我的</Text>\n      <Text style={{ fontSize: '13px', color: '#64748b', display: 'block', marginBottom: '16px' }}>{status}</Text>\n      <Button type="primary" onClick={() => void handleLogin()}>微信快捷登录</Button>\n      <PrivacyAuthModal appName=${JSON.stringify(input.projectName)} />\n    </View>\n  );\n}\n` },
    { path: 'src/subpackages/detail/index.tsx', content: `import { View, Text } from '@tarojs/components';\nexport default function DetailSubpackagePage() { return <View style={{ padding: '16px', minHeight: '100dvh' }}><Text>独立分包页面（不占用主包 2MB 配额）</Text></View>; }\n` },
  ];
}

function buildNativeIosFiles(appPascal: string): TerminalExportFile[] {
  return [
    { path: 'Package.swift', content: `// swift-tools-version: 5.10\nimport PackageDescription\nlet package = Package(name: "${appPascal}", platforms: [.iOS(.v17)], products: [.library(name: "${appPascal}", targets: ["${appPascal}"])], targets: [.target(name: "${appPascal}", path: "Sources")])\n` },
    { path: 'Sources/Data/KeychainStore.swift', content: `import Foundation\nimport Security\npublic enum KeychainStore {\n  public static func save(key: String, value: String) -> Bool {\n    guard let data = value.data(using: .utf8) else { return false }\n    let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: key, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly, kSecValueData as String: data]\n    SecItemDelete(q as CFDictionary)\n    return SecItemAdd(q as CFDictionary, nil) == errSecSuccess\n  }\n}\n` },
    { path: 'Sources/Data/APIClient.swift', content: `import Foundation\npublic actor APIClient {\n  private let baseURL: URL; private let session: URLSession\n  public init(baseURL: URL) { self.baseURL = baseURL; let c = URLSessionConfiguration.default; c.timeoutIntervalForRequest = 10; self.session = URLSession(configuration: c) }\n  public func fetchHealth() async throws -> Data {\n    var r = URLRequest(url: baseURL.appendingPathComponent("api/health")); r.setValue(UUID().uuidString, forHTTPHeaderField: "X-Request-Id")\n    let (d, resp) = try await session.data(for: r); guard let h = resp as? HTTPURLResponse, (200..<300).contains(h.statusCode) else { throw URLError(.badServerResponse) }; return d\n  }\n}\n` },
    { path: 'Sources/Presentation/HomeView.swift', content: '' },
  ];
}

function buildNativeAndroidFiles(pkg: string): { androidPkg: string; pkgPath: string; files: TerminalExportFile[] } {
  const androidPkg = `com.forgeflow.${pkg.replace(/[^a-z0-9]/g, '') || 'app'}`;
  const pkgPath = androidPkg.replace(/\./g, '/');
  return {
    androidPkg, pkgPath,
    files: [
      { path: 'settings.gradle.kts', content: `rootProject.name = "${pkg}"\ninclude(":app")\n` },
      { path: 'app/build.gradle.kts', content: `plugins { id("com.android.application"); id("org.jetbrains.kotlin.android") }\nandroid {\n  namespace = "${androidPkg}"; compileSdk = 35\n  defaultConfig { applicationId = "${androidPkg}"; minSdk = 26; targetSdk = 35; versionCode = 1; versionName = "1.0.0" }\n  buildTypes { release { isMinifyEnabled = true; proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro") } }\n  buildFeatures { compose = true }\n}\n` },
      { path: 'app/src/main/res/xml/network_security_config.xml', content: `<?xml version="1.0" encoding="utf-8"?>\n<network-security-config><base-config cleartextTrafficPermitted="false" /></network-security-config>\n` },
      { path: `app/src/main/java/${pkgPath}/MainActivity.kt`, content: '' },
    ],
  };
}

function buildCrossMobileFiles(input: TerminalExportInput, pkg: string): TerminalExportFile[] {
  return input.frontendFramework === 'flutter-mobile'
    ? [
        { path: 'pubspec.yaml', content: `name: ${pkg.replace(/-/g, '_')}\ndescription: ${input.projectName}\nversion: 1.0.0+1\nenvironment:\n  sdk: '>=3.4.0 <4.0.0'\ndependencies:\n  flutter:\n    sdk: flutter\n  flutter_secure_storage: ^9.2.2\n` },
        { path: 'lib/main.dart', content: `import 'package:flutter/material.dart';\nvoid main() => runApp(const ForgeFlowApp());\nclass ForgeFlowApp extends StatelessWidget {\n  const ForgeFlowApp({super.key});\n  @override Widget build(BuildContext context) => MaterialApp(title: ${JSON.stringify(input.projectName)}, theme: ThemeData(useMaterial3: true), home: const Scaffold(body: SafeArea(child: Center(child: Text(${JSON.stringify(input.projectName)})))));\n}\n` },
      ]
    : [
        { path: 'package.json', content: json({ name: `${pkg}-expo`, version: '1.0.0', private: true, main: 'expo/AppEntry.js', scripts: { start: 'expo start', ios: 'expo start --ios', android: 'expo start --android' }, dependencies: { expo: '~52.0.0', 'expo-secure-store': '~14.0.0', react: '18.3.1', 'react-native': '0.76.5' } }) },
        { path: 'app.json', content: json({ expo: { name: input.projectName, slug: pkg, version: '1.0.0', userInterfaceStyle: 'automatic' } }) },
      ];
}

function buildWebViteStackFiles(input: TerminalExportInput, pkg: string): TerminalExportFile[] {
  const isVue = input.frontendFramework === 'vue3-vite';
  const routes = input.apiRoutes ?? ['GET /api/health'];
  const tsModels = buildModels(input.tables ?? {}, 'ts');
  const apiClient = `import type * as Models from '../domain/models';\nconst API_BASE = import.meta.env.VITE_API_BASE_URL || '';\nexport const DISCOVERED_API_ROUTES = ${json(routes)} as const;\nexport async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {\n  const res = await fetch(\`\${API_BASE}\${path}\`, { ...init, headers: { 'content-type': 'application/json', 'x-request-id': crypto.randomUUID(), ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(8000) });\n  if (!res.ok) throw new Error(\`HTTP \${res.status}\`);\n  return (await res.json()) as T;\n}\nexport type _DomainModels = typeof Models;\n`;
  if (isVue) {
    return [
      { path: 'package.json', content: json({ name: `${pkg}-vue3-vite`, version: '1.0.0', private: true, type: 'module', scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' }, dependencies: { vue: '^3.5.13' }, devDependencies: { '@vitejs/plugin-vue': '^5.2.1', tailwindcss: '^4.0.0', typescript: '^5.8.0', vite: '^6.2.0' } }) },
      { path: 'vite.config.ts', content: `import { defineConfig } from 'vite';\nimport vue from '@vitejs/plugin-vue';\nexport default defineConfig({ plugins: [vue()], server: { proxy: { '/api': 'http://127.0.0.1:3000' } } });\n` },
      { path: 'src/domain/models.ts', content: tsModels },
      { path: 'src/api/client.ts', content: apiClient },
      { path: 'src/App.vue', content: `<script setup lang="ts">\nimport { onMounted, ref } from 'vue';\nimport { apiRequest, DISCOVERED_API_ROUTES } from './api/client';\nconst health = ref('checking...');\nonMounted(async () => { try { health.value = (await apiRequest<{ status?: string }>('/api/health')).status ?? 'ok'; } catch { health.value = 'offline'; } });\n</script>\n<template><main class="min-h-screen p-8 max-w-5xl mx-auto space-y-6"><h1 class="text-3xl font-bold">${input.projectName}</h1><p class="text-sm opacity-80">Backend Health: {{ health }} · Wired Routes: {{ DISCOVERED_API_ROUTES.length }}</p></main></template>\n` },
    ];
  }
  return [
    { path: 'package.json', content: json({ name: `${pkg}-react-vite`, version: '1.0.0', private: true, type: 'module', scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' }, dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0', 'lucide-react': '^0.475.0' }, devDependencies: { '@vitejs/plugin-react': '^4.3.4', tailwindcss: '^4.0.0', typescript: '^5.8.0', vite: '^6.2.0' } }) },
    { path: 'vite.config.ts', content: `import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nexport default defineConfig({ plugins: [react()], server: { proxy: { '/api': 'http://127.0.0.1:3000' } } });\n` },
    { path: 'src/domain/models.ts', content: tsModels },
    { path: 'src/api/client.ts', content: apiClient },
    { path: 'src/App.tsx', content: '' },
  ];
}

export function buildTerminalExportFiles(input: TerminalExportInput): TerminalExportBundle {
  const pkg = sanitizeSlug(input.slug || input.projectName);
  const spec = getTerminalProfileSpec(input.terminalFormFactor);
  const tables = input.tables ?? {};
  const apiRoutes = input.apiRoutes ?? [];
  const screenCtx = extractDomainScreenContext({ projectName: input.projectName, tables, apiRoutes, tokensCss: input.tokensCss });
  const inferredTarget = input.terminalFormFactor === 'desktop'
    ? 'desktop'
    : input.terminalFormFactor === 'web'
      ? 'web'
      : 'mobile';
  const hwPolicy = resolveFrameworkPlan({
    requirement: input.requirement,
    targetType: inferredTarget,
    preferences: { frontendFramework: input.frontendFramework },
  }).hardwareCrypto;
  const hwEnabled = hwPolicy.tier !== 'standard';

  let files: TerminalExportFile[];
  if (input.terminalFormFactor === 'miniprogram') {
    files = [
      ...buildMiniProgramFiles(input, pkg).map((f) => f.path === 'src/pages/index/index.tsx' ? { ...f, content: buildTaroInteractiveScreen(screenCtx) } : f),
      { path: 'src/domain/models.ts', content: buildModels(tables, 'ts') },
      { path: 'src/domain/routes.ts', content: `export const BACKEND_API_ROUTES = ${json(apiRoutes)} as const;\n` },
      ...(hwEnabled ? [{
        path: 'src/adapters/soter-auth.ts',
        content: `import Taro from '@tarojs/taro';\nexport async function verifySoterBiometricChallenge(challenge: string, authContent = '确认敏感操作'): Promise<{ ok: boolean; resultJSON?: string; resultJSONSignature?: string; reason?: string }> {\n  try {\n    const support = await Taro.checkIsSupportSoterAuthentication();\n    const modes = support.supportMode ?? [];\n    if (!modes.length) return { ok: false, reason: 'SOTER_UNSUPPORTED_DEVICE' };\n    const res = await Taro.startSoterAuthentication({ requestAuthModes: modes, challenge, authContent });\n    return { ok: true, resultJSON: res.resultJSON, resultJSONSignature: res.resultJSONSignature };\n  } catch (err) { return { ok: false, reason: err instanceof Error ? err.message : 'SOTER_FAILED' }; }\n}\n`,
      }] : []),
    ];
  } else if (input.terminalFormFactor === 'native-ios') {
    files = [
      ...buildNativeIosFiles(toPascal(pkg)).map((f) => f.path === 'Sources/Presentation/HomeView.swift' ? { ...f, content: buildSwiftInteractiveView(screenCtx) } : f),
      { path: 'Sources/Domain/Models.swift', content: buildModels(tables, 'swift') },
      ...(hwEnabled ? [{
        path: 'Sources/Data/SecureEnclaveVault.swift',
        content: `import Foundation\nimport Security\n\n/// Hardware-backed ECDSA P-256 key inside Apple Secure Enclave (private key never leaves chip).\npublic enum SecureEnclaveVault {\n  public static func createOrLoadKey(tag: String) throws -> SecKey {\n    let tagData = Data(tag.utf8)\n    let query: [String: Any] = [kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tagData, kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecReturnRef as String: true]\n    var item: CFTypeRef?\n    if SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let existing = item { return existing as! SecKey }\n    var error: Unmanaged<CFError>?\n    guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet], &error) else { throw error!.takeRetainedValue() }\n    let attrs: [String: Any] = [\n      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,\n      kSecAttrKeySizeInBits as String: 256,\n      kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,\n      kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: true, kSecAttrApplicationTag as String: tagData, kSecAttrAccessControl as String: access],\n    ]\n    guard let key = SecKeyCreateRandomKey(attrs as CFDictionary, &error) else { throw error!.takeRetainedValue() }\n    return key\n  }\n  public static func signChallenge(_ payload: Data, tag: String) throws -> Data {\n    let key = try createOrLoadKey(tag: tag)\n    var error: Unmanaged<CFError>?\n    guard let sig = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, payload as CFData, &error) else { throw error!.takeRetainedValue() }\n    return sig as Data\n  }\n}\n`,
      }] : []),
    ];
  } else if (input.terminalFormFactor === 'native-android') {
    const a = buildNativeAndroidFiles(pkg);
    files = [
      ...a.files.map((f) => f.path.endsWith('/MainActivity.kt') ? { ...f, content: buildAndroidInteractiveActivity(a.androidPkg, screenCtx) } : f),
      { path: `app/src/main/java/${a.pkgPath}/domain/Models.kt`, content: buildModels(tables, 'kotlin', a.androidPkg) },
      ...(hwEnabled ? [{
        path: `app/src/main/java/${a.pkgPath}/security/HardwareKeystore.kt`,
        content: `package ${a.androidPkg}.security\n\nimport android.security.keystore.KeyGenParameterSpec\nimport android.security.keystore.KeyProperties\nimport java.security.KeyPairGenerator\nimport java.security.KeyStore\nimport java.security.Signature\n\nobject HardwareKeystore {\n  private const val PROVIDER = "AndroidKeyStore"\n  fun ensureSigningKey(alias: String) {\n    val ks = KeyStore.getInstance(PROVIDER).apply { load(null) }\n    if (ks.containsAlias(alias)) return\n    val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER)\n    fun buildSpec(strongBox: Boolean) = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)\n      .setDigests(KeyProperties.DIGEST_SHA256)\n      .setUserAuthenticationRequired(true)\n      .apply { if (strongBox) setIsStrongBoxBacked(true) }\n      .build()\n    try { gen.initialize(buildSpec(true)); gen.generateKeyPair() }\n    catch (_: Exception) { gen.initialize(buildSpec(false)); gen.generateKeyPair() }\n  }\n  fun signChallenge(alias: String, payload: ByteArray): ByteArray {\n    ensureSigningKey(alias)\n    val ks = KeyStore.getInstance(PROVIDER).apply { load(null) }\n    val pk = ks.getKey(alias, null) as java.security.PrivateKey\n    return Signature.getInstance("SHA256withECDSA").apply { initSign(pk); update(payload) }.sign()\n  }\n}\n`,
      }] : []),
    ];
  } else if (input.terminalFormFactor === 'hybrid-mobile') {
    files = [
      { path: 'capacitor.config.ts', content: `import type { CapacitorConfig } from '@capacitor/cli';\nconst config: CapacitorConfig = {\n  appId: 'com.forgeflow.${pkg.replace(/-/g, '')}',\n  appName: ${JSON.stringify(input.projectName)},\n  webDir: 'dist',\n  server: { androidScheme: 'https', allowNavigation: ['api.example.com'] },\n};\nexport default config;\n` },
      { path: 'src/bridge/native-bridge.ts', content: `const ALLOWED_ORIGINS = new Set(['https://app.example.com', 'capacitor://localhost']);\nexport function listenNativeMessage(handler: (payload: unknown) => void): () => void {\n  const onMsg = (ev: MessageEvent) => { if (!ALLOWED_ORIGINS.has(ev.origin)) return; handler(ev.data); };\n  window.addEventListener('message', onMsg);\n  return () => window.removeEventListener('message', onMsg);\n}\n` },
      ...buildWebViteStackFiles(input, pkg).map((f) => f.path === 'src/App.tsx' ? { ...f, content: buildWebInteractiveAppTsx(screenCtx) } : f),
      ...(hwEnabled ? [{ path: 'src/security/hardware-auth.ts', content: buildBrowserHardwareAuthModule() }] : []),
    ];
  } else if (input.terminalFormFactor === 'desktop') {
    const desktopExtra: TerminalExportFile[] = input.frontendFramework === 'tauri-desktop'
      ? [
          { path: 'src-tauri/Cargo.toml', content: `[package]\nname = "${pkg.replace(/-/g, '_')}"\nversion = "0.1.0"\nedition = "2021"\n\n[build-dependencies]\ntauri-build = { version = "2", features = [] }\n\n[dependencies]\ntauri = { version = "2", features = [] }\nserde = { version = "1", features = ["derive"] }\nserde_json = "1"\n\n[profile.release]\nlto = true\ncodegen-units = 1\npanic = "abort"\nstrip = true\n` },
          { path: 'src-tauri/build.rs', content: `fn main() {\n  tauri_build::build();\n}\n` },
          { path: 'src-tauri/src/main.rs', content: `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]\n${hwEnabled ? 'mod keystore;\n' : ''}\n#[tauri::command]\nfn app_health() -> serde_json::Value {\n  serde_json::json!({ "ok": true, "status": "ok", "app": ${JSON.stringify(input.projectName)} })\n}\n\nfn main() {\n  tauri::Builder::default()\n    .invoke_handler(tauri::generate_handler![app_health])\n    .run(tauri::generate_context!())\n    .expect("error while running tauri application");\n}\n` },
          ...(hwEnabled ? [{
            path: 'src-tauri/src/keystore.rs',
            content: `/// OS Keyring / TPM 2.0 / Apple Secure Enclave adapter boundary.\n/// Wire the \`keyring\` crate or platform TPM/SE API here so master keys never hit plaintext disk.\npub fn keystore_backend() -> &'static str {\n  #[cfg(target_os = "macos")]\n  { "apple-keychain-secure-enclave" }\n  #[cfg(target_os = "windows")]\n  { "windows-credential-manager-tpm" }\n  #[cfg(not(any(target_os = "macos", target_os = "windows")))]\n  { "linux-secret-service" }\n}\n`,
          }] : []),
          { path: 'src-tauri/tauri.conf.json', content: json({ productName: input.projectName, version: '0.1.0', identifier: `com.forgeflow.${pkg.replace(/-/g, '')}`, build: { frontendDist: '../dist' }, app: { windows: [{ title: input.projectName, width: 1280, height: 800, minWidth: 1024, minHeight: 680 }], security: { csp: "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'" } } }) },
          { path: 'src-tauri/capabilities/default.json', content: json({ identifier: 'default', description: 'Least-privilege desktop capability', windows: ['main'], permissions: ['core:default'] }) },
        ]
      : [
          { path: 'electron/main.ts', content: `import { app, BrowserWindow, shell } from 'electron';\nimport path from 'node:path';\nfunction createWindow() {\n  const win = new BrowserWindow({ width: 1280, height: 800, minWidth: 1024, minHeight: 680, webPreferences: { preload: path.join(__dirname, 'preload.js'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true } });\n  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:|^mailto:/i.test(url)) void shell.openExternal(url); return { action: 'deny' }; });\n  void win.loadFile(path.join(__dirname, '../dist/index.html'));\n}\napp.whenReady().then(createWindow);\napp.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });\napp.on('before-quit', () => { /* flush local DB cleanly */ });\n` },
          { path: 'electron/preload.ts', content: `import { contextBridge, ipcRenderer } from 'electron';\ncontextBridge.exposeInMainWorld('desktopAPI', Object.freeze({ getVersion: () => ipcRenderer.invoke('app:version') }));\n` },
        ];
    files = [...desktopExtra, ...buildWebViteStackFiles(input, pkg).map((f) => f.path === 'src/App.tsx' ? { ...f, content: buildWebInteractiveAppTsx(screenCtx) } : f)];
  } else if (input.terminalFormFactor === 'web') {
    files = [
      ...buildWebViteStackFiles(input, pkg).map((f) => f.path === 'src/App.tsx' ? { ...f, content: buildWebInteractiveAppTsx(screenCtx) } : f),
      ...(hwEnabled ? [{ path: 'src/security/hardware-auth.ts', content: buildBrowserHardwareAuthModule() }] : []),
    ];
  } else {
    files = [...buildCrossMobileFiles(input, pkg), { path: 'src/domain/models.ts', content: buildModels(tables, 'ts') }];
  }

  if (input.tokensCss?.trim()) files.push({ path: 'src/styles/design-tokens.css', content: input.tokensCss });
  if (input.schemaSql?.trim()) files.push({ path: 'docs/schema.sql', content: input.schemaSql });
  if (input.specMd?.trim()) files.push({ path: 'docs/02-spec.md', content: input.specMd });
  files.push({
    path: 'README.md',
    content: `# ${input.projectName} — ${spec.label} 终端工程包\n\n基于 S2/S4 实际表结构（${Object.keys(tables).length} 张表）与 API 契约（${apiRoutes.length} 条路由）自动生成。\n\n## 内置端规范摘要\n${spec.frontendStandards.map((s) => `- ${s}`).join('\n')}\n`,
  });

  const rootDirName = `${pkg}-${input.terminalFormFactor}`;
  return { terminalFormFactor: input.terminalFormFactor, terminalLabel: spec.label, archiveFilename: `${rootDirName}.tar.gz`, rootDirName, files };
}

export async function exportTerminalArchiveBuffer(
  workspacePath: string,
  meta: Omit<TerminalExportInput, 'schemaSql' | 'specMd' | 'tokensCss' | 'tables' | 'apiRoutes'>
): Promise<{ filename: string; buffer: Buffer; fileCount: number; terminalLabel: string }> {
  const readOpt = (rel: string) => { const p = path.join(workspacePath, rel); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined; };
  const bundle = buildTerminalExportFiles({
    ...meta,
    schemaSql: readOpt('.pipeline/schema.sql'), specMd: readOpt('.pipeline/02-spec.md'), tokensCss: readOpt('.pipeline/design-tokens.css'),
    tables: extractSchemaSnapshot(workspacePath), apiRoutes: extractApiRouteSnapshot(workspacePath),
  });
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-term-export-'));
  try {
    const stageDir = path.join(tmpBase, bundle.rootDirName);
    for (const file of bundle.files) {
      const abs = path.resolve(stageDir, file.path);
      if (!abs.startsWith(stageDir + path.sep)) throw new Error(`Unsafe export path rejected: ${file.path}`);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, file.content, 'utf8');
    }
    const tarAbs = path.join(tmpBase, bundle.archiveFilename);
    await execFileAsync('tar', ['-czf', tarAbs, '-C', tmpBase, bundle.rootDirName], { timeout: 15_000 });
    return { filename: bundle.archiveFilename, buffer: fs.readFileSync(tarAbs), fileCount: bundle.files.length, terminalLabel: bundle.terminalLabel };
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}
