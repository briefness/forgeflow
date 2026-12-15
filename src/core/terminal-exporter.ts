/**
 * Compilable Native & Mini-Program Project Scaffold Exporter (`src/core/terminal-exporter.ts`).
 *
 * Generates ready-to-open platform-idiomatic starter projects (Taro/UniApp Mini-Program,
 * Native iOS SwiftUI, Native Android Jetpack Compose, Flutter, or Expo RN) carrying the
 * workspace's real `.pipeline/schema.sql`, `.pipeline/02-spec.md`, and per-layer standards.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { FrontendFrameworkId } from './profiles/framework-catalog.js';
import {
  extractApiRouteSnapshot,
  extractSchemaSnapshot,
  type TableSchemaInfo,
} from './iteration-drift.js';
import {
  buildAndroidInteractiveActivity,
  buildSwiftInteractiveView,
  buildTaroInteractiveScreen,
  buildWebInteractiveAppTsx,
  extractDomainScreenContext,
} from './terminal-screen-synthesizer.js';
import {
  getTerminalProfileSpec,
  type TerminalFormFactor,
} from './profiles/terminal-standards.js';

const execFileAsync = promisify(execFile);

export interface TerminalExportFile {
  path: string;
  content: string;
}

export interface TerminalExportInput {
  projectName: string;
  slug: string;
  requirement: string;
  terminalFormFactor: TerminalFormFactor;
  frontendFramework: Exclude<FrontendFrameworkId, 'auto'>;
  schemaSql?: string;
  specMd?: string;
  tokensCss?: string;
  tables?: Record<string, TableSchemaInfo>;
  apiRoutes?: string[];
}

export interface TerminalExportBundle {
  terminalFormFactor: TerminalFormFactor;
  terminalLabel: string;
  archiveFilename: string;
  rootDirName: string;
  files: TerminalExportFile[];
}

function sanitizePackageSlug(slug: string): string {
  return slug.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'forgeflow-app';
}

function toPascalCase(slug: string): string {
  return (
    slug
      .split(/[^a-zA-Z0-9]+/)
      .filter(Boolean)
      .map((s) => s[0]!.toUpperCase() + s.slice(1).toLowerCase())
      .join('') || 'ForgeFlowApp'
  );
}

function buildMiniProgramFiles(input: TerminalExportInput, pkg: string): TerminalExportFile[] {
  const isUniApp = input.frontendFramework === 'uniapp-miniprogram';
  if (isUniApp) {
    return [
      {
        path: 'package.json',
        content: JSON.stringify(
          {
            name: `${pkg}-uniapp`,
            version: '1.0.0',
            private: true,
            scripts: {
              'dev:mp-weixin': 'uni -p mp-weixin',
              'build:mp-weixin': 'uni build -p mp-weixin',
            },
            dependencies: {
              vue: '^3.5.0',
              '@dcloudio/uni-app': '^3.0.0-alpha',
            },
          },
          null,
          2
        ),
      },
      {
        path: 'src/pages.json',
        content: JSON.stringify(
          {
            pages: [{ path: 'pages/index/index', style: { navigationStyle: 'custom' } }],
            subPackages: [
              {
                root: 'subpackages/detail',
                pages: [{ path: 'index', style: { navigationBarTitleText: '详情' } }],
              },
            ],
            lazyCodeLoading: 'requiredComponents',
            tabBar: {
              color: '#8c92a4',
              selectedColor: '#2563eb',
              backgroundColor: '#ffffff',
              list: [
                { pagePath: 'pages/index/index', text: '首页' },
                { pagePath: 'pages/index/index', text: '发现' },
                { pagePath: 'pages/index/index', text: '我的' },
              ],
            },
          },
          null,
          2
        ),
      },
      {
        path: 'src/services/request.ts',
        content: `/** UniApp 跨端请求适配器（内置超时、X-Request-Id 与 Idempotency-Key 防重） */\nexport interface ApiOptions {\n  url: string;\n  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';\n  data?: Record<string, unknown>;\n  idempotencyKey?: string;\n}\n\nconst BASE_URL = import.meta.env.VITE_API_BASE_URL || 'https://api.example.com';\n\nexport function request<T>(opts: ApiOptions): Promise<T> {\n  const requestId = \`req-\${Date.now()}-\${Math.random().toString(36).slice(2, 8)}\`;\n  return new Promise((resolve, reject) => {\n    uni.request({\n      url: \`\${BASE_URL}\${opts.url}\`,\n      method: opts.method ?? 'GET',\n      data: opts.data,\n      timeout: 8000,\n      header: {\n        'Content-Type': 'application/json',\n        'X-Request-Id': requestId,\n        ...(opts.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : {}),\n      },\n      success: (res) => {\n        if (res.statusCode >= 200 && res.statusCode < 300) resolve(res.data as T);\n        else reject(new Error(\`HTTP \${res.statusCode}\`));\n      },\n      fail: (err) => reject(err),\n    });\n  });\n}\n`,
      },
      {
        path: 'src/pages/index/index.vue',
        content: `<script setup lang="ts">\nimport { onMounted, ref } from 'vue';\n\nconst statusBarHeight = ref(44);\nconst capsuleRightPadding = ref(104);\n\nonMounted(() => {\n  const sys = uni.getSystemInfoSync?.();\n  if (sys?.statusBarHeight) statusBarHeight.value = sys.statusBarHeight;\n  // 预留微信右上角胶囊安全避让宽度\n  const menu = uni.getMenuButtonBoundingClientRect?.();\n  if (menu && sys?.windowWidth) {\n    capsuleRightPadding.value = Math.max(96, sys.windowWidth - menu.left + 12);\n  }\n});\n</script>\n\n<template>\n  <view class="page" :style="{ paddingTop: statusBarHeight + 'px' }">\n    <view class="nav" :style="{ paddingRight: capsuleRightPadding + 'px' }">\n      <text class="title">${input.projectName}</text>\n    </view>\n    <view class="card">\n      <text class="desc">已按主包 <=2MB 分包、胶囊避让与跨端适配器规范生成，可直接导入 HBuilderX / 微信开发者工具编译。</text>\n    </view>\n  </view>\n</template>\n`,
      },
    ];
  }

  return [
    {
      path: 'package.json',
      content: JSON.stringify(
        {
          name: `${pkg}-taro-miniprogram`,
          version: '1.0.0',
          private: true,
          scripts: {
            'dev:weapp': 'taro build --type weapp --watch',
            'build:weapp': 'taro build --type weapp',
            'build:alipay': 'taro build --type alipay',
          },
          dependencies: {
            '@tarojs/components': '^4.0.0',
            '@tarojs/runtime': '^4.0.0',
            '@tarojs/taro': '^4.0.0',
            react: '^18.3.0',
          },
        },
        null,
        2
      ),
    },
    {
      path: 'project.config.json',
      content: JSON.stringify(
        {
          miniprogramRoot: 'dist/',
          projectname: pkg,
          description: input.projectName,
          appid: 'touristappid',
          setting: { es6: true, enhance: true, minified: true, urlCheck: true },
          compileType: 'miniprogram',
        },
        null,
        2
      ),
    },
    {
      path: 'src/app.config.ts',
      content: `export default defineAppConfig({\n  pages: ['pages/index/index'],\n  subPackages: [\n    {\n      root: 'subpackages/detail',\n      pages: ['index'],\n    },\n  ],\n  lazyCodeLoading: 'requiredComponents',\n  window: {\n    navigationStyle: 'custom',\n    backgroundTextStyle: 'dark',\n    navigationBarTitleText: ${JSON.stringify(input.projectName)},\n  },\n  tabBar: {\n    color: '#8c92a4',\n    selectedColor: '#2563eb',\n    backgroundColor: '#ffffff',\n    list: [\n      { pagePath: 'pages/index/index', text: '首页' },\n      { pagePath: 'pages/index/index', text: '服务' },\n      { pagePath: 'pages/index/index', text: '我的' },\n    ],\n  },\n});\n`,
    },
    {
      path: 'src/hooks/useCapsuleMetrics.ts',
      content: `import Taro from '@tarojs/taro';\nimport { useMemo } from 'react';\n\n/** 动态计算状态栏高度与微信右上角胶囊避让距离 */\nexport function useCapsuleMetrics() {\n  return useMemo(() => {\n    try {\n      const sys = Taro.getWindowInfo?.() ?? Taro.getSystemInfoSync();\n      const menu = Taro.getMenuButtonBoundingClientRect();\n      const statusBarHeight = sys.statusBarHeight ?? 44;\n      const navHeight = (menu.top - statusBarHeight) * 2 + menu.height;\n      const rightSafePadding = Math.max(98, (sys.windowWidth ?? 390) - menu.left + 12);\n      return { statusBarHeight, navHeight, rightSafePadding };\n    } catch {\n      return { statusBarHeight: 44, navHeight: 44, rightSafePadding: 104 };\n    }\n  }, []);\n}\n`,
    },
    {
      path: 'src/adapters/wx-request.ts',
      content: `import Taro from '@tarojs/taro';\n\nconst API_BASE = process.env.TARO_APP_API_BASE || 'https://api.example.com';\n\n/** 小程序 HTTPS 适配器（零 DOM 依赖、超时控制、X-Request-Id 与 Idempotency-Key） */\nexport async function wxApiRequest<T>(path: string, opts?: {\n  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';\n  data?: Record<string, unknown>;\n  idempotencyKey?: string;\n}): Promise<T> {\n  const requestId = \`mp-\${Date.now()}-\${Math.random().toString(36).slice(2, 8)}\`;\n  const res = await Taro.request<T>({\n    url: \`\${API_BASE}\${path}\`,\n    method: opts?.method ?? 'GET',\n    data: opts?.data,\n    timeout: 8000,\n    header: {\n      'content-type': 'application/json',\n      'X-Request-Id': requestId,\n      ...(opts?.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : {}),\n    },\n  });\n  if (res.statusCode < 200 || res.statusCode >= 300) {\n    throw new Error(\`MiniProgram API error \${res.statusCode}\`);\n  }\n  return res.data;\n}\n`,
    },
    {
      path: 'src/pages/index/index.tsx',
      content: `import { View, Text } from '@tarojs/components';\nimport { useCapsuleMetrics } from '../../hooks/useCapsuleMetrics';\n\nexport default function IndexPage() {\n  const { statusBarHeight, navHeight, rightSafePadding } = useCapsuleMetrics();\n  return (\n    <View style={{ paddingTop: \`\${statusBarHeight}px\`, paddingBottom: 'env(safe-area-inset-bottom)' }}>\n      <View style={{ height: \`\${navHeight}px\`, paddingRight: \`\${rightSafePadding}px\`, display: 'flex', alignItems: 'center', paddingLeft: '16px' }}>\n        <Text style={{ fontWeight: 700, fontSize: '17px' }}>${input.projectName}</Text>\n      </View>\n      <View style={{ padding: '16px' }}>\n        <Text>已遵循主包 <=2MB 分包、胶囊避让与最小差量更新规范，可直接用微信开发者工具打开。</Text>\n      </View>\n    </View>\n  );\n}\n`,
    },
    {
      path: 'src/subpackages/detail/index.tsx',
      content: `import { View, Text } from '@tarojs/components';\n\nexport default function DetailSubpackagePage() {\n  return (\n    <View style={{ padding: '16px' }}>\n      <Text>独立分包页面（不占用主包 2MB 配额）</Text>\n    </View>\n  );\n}\n`,
    },
  ];
}

function buildNativeIosFiles(input: TerminalExportInput, appPascal: string): TerminalExportFile[] {
  return [
    {
      path: 'Package.swift',
      content: `// swift-tools-version: 5.10\nimport PackageDescription\n\nlet package = Package(\n  name: "${appPascal}",\n  platforms: [.iOS(.v17)],\n  products: [.library(name: "${appPascal}", targets: ["${appPascal}"])],\n  targets: [.target(name: "${appPascal}", path: "Sources")]\n)\n`,
    },
    {
      path: 'Sources/Data/KeychainStore.swift',
      content: `import Foundation\nimport Security\n\n/// Hardware-backed iOS Keychain wrapper (never store tokens in UserDefaults).\npublic enum KeychainStore {\n  public static func save(key: String, value: String) -> Bool {\n    guard let data = value.data(using: .utf8) else { return false }\n    let query: [String: Any] = [\n      kSecClass as String: kSecClassGenericPassword,\n      kSecAttrAccount as String: key,\n      kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,\n      kSecValueData as String: data,\n    ]\n    SecItemDelete(query as CFDictionary)\n    return SecItemAdd(query as CFDictionary, nil) == errSecSuccess\n  }\n}\n`,
    },
    {
      path: 'Sources/Data/APIClient.swift',
      content: `import Foundation\n\npublic actor APIClient {\n  private let baseURL: URL\n  private let session: URLSession\n\n  public init(baseURL: URL) {\n    self.baseURL = baseURL\n    let cfg = URLSessionConfiguration.default\n    cfg.timeoutIntervalForRequest = 10\n    self.session = URLSession(configuration: cfg)\n  }\n\n  public func fetchHealth() async throws -> Data {\n    var req = URLRequest(url: baseURL.appendingPathComponent("api/health"))\n    req.setValue(UUID().uuidString, forHTTPHeaderField: "X-Request-Id")\n    let (data, resp) = try await session.data(for: req)\n    guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {\n      throw URLError(.badServerResponse)\n    }\n    return data\n  }\n}\n`,
    },
    {
      path: 'Sources/Presentation/HomeView.swift',
      content: `import SwiftUI\n\n@MainActor\n@Observable\npublic final class HomeViewModel {\n  public var statusText = "Ready"\n  public init() {}\n}\n\npublic struct HomeView: View {\n  @State private var vm = HomeViewModel()\n  public init() {}\n\n  public var body: some View {\n    NavigationStack {\n      List {\n        Section("${input.projectName}") {\n          Text(vm.statusText)\n            .accessibilityLabel("应用状态")\n        }\n      }\n      .navigationTitle("${input.projectName}")\n    }\n  }\n}\n`,
    },
  ];
}

function buildNativeAndroidFiles(input: TerminalExportInput, pkg: string): TerminalExportFile[] {
  const androidPkg = `com.forgeflow.${pkg.replace(/[^a-z0-9]/g, '') || 'app'}`;
  const pkgPath = androidPkg.replace(/\./g, '/');
  return [
    {
      path: 'settings.gradle.kts',
      content: `rootProject.name = "${pkg}"\ninclude(":app")\n`,
    },
    {
      path: 'app/build.gradle.kts',
      content: `plugins {\n  id("com.android.application")\n  id("org.jetbrains.kotlin.android")\n}\n\nandroid {\n  namespace = "${androidPkg}"\n  compileSdk = 35\n  defaultConfig {\n    applicationId = "${androidPkg}"\n    minSdk = 26\n    targetSdk = 35\n    versionCode = 1\n    versionName = "1.0.0"\n  }\n  buildTypes {\n    release {\n      isMinifyEnabled = true\n      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")\n    }\n  }\n  buildFeatures { compose = true }\n}\n`,
    },
    {
      path: 'app/src/main/res/xml/network_security_config.xml',
      content: `<?xml version="1.0" encoding="utf-8"?>\n<network-security-config>\n  <base-config cleartextTrafficPermitted="false" />\n</network-security-config>\n`,
    },
    {
      path: `app/src/main/java/${pkgPath}/MainActivity.kt`,
      content: `package ${androidPkg}\n\nimport android.os.Bundle\nimport androidx.activity.ComponentActivity\nimport androidx.activity.compose.setContent\nimport androidx.activity.enableEdgeToEdge\nimport androidx.compose.foundation.layout.padding\nimport androidx.compose.material3.*\nimport androidx.compose.ui.Modifier\n\nclass MainActivity : ComponentActivity() {\n  override fun onCreate(savedInstanceState: Bundle?) {\n    super.onCreate(savedInstanceState)\n    enableEdgeToEdge()\n    setContent {\n      MaterialTheme {\n        Scaffold(topBar = { TopAppBar(title = { Text("${input.projectName}") }) }) { innerPadding ->\n          Text(\n            text = "Material 3 + Edge-to-Edge WindowInsets + StateFlow UDF ready.",\n            modifier = Modifier.padding(innerPadding)\n          )\n        }\n      }\n    }\n  }\n}\n`,
    },
  ];
}

function buildCrossMobileFiles(input: TerminalExportInput, pkg: string): TerminalExportFile[] {
  if (input.frontendFramework === 'flutter-mobile') {
    return [
      {
        path: 'pubspec.yaml',
        content: `name: ${pkg.replace(/-/g, '_')}\ndescription: ${input.projectName}\nversion: 1.0.0+1\nenvironment:\n  sdk: '>=3.4.0 <4.0.0'\ndependencies:\n  flutter:\n    sdk: flutter\n  flutter_secure_storage: ^9.2.2\n`,
      },
      {
        path: 'lib/main.dart',
        content: `import 'package:flutter/material.dart';\n\nvoid main() => runApp(const ForgeFlowApp());\n\nclass ForgeFlowApp extends StatelessWidget {\n  const ForgeFlowApp({super.key});\n  @override\n  Widget build(BuildContext context) {\n    return MaterialApp(\n      title: ${JSON.stringify(input.projectName)},\n      theme: ThemeData(useMaterial3: true),\n      home: const Scaffold(\n        body: SafeArea(child: Center(child: Text(${JSON.stringify(input.projectName)}))),\n      ),\n    );\n  }\n}\n`,
      },
    ];
  }
  return [
    {
      path: 'package.json',
      content: JSON.stringify(
        {
          name: `${pkg}-expo`,
          version: '1.0.0',
          private: true,
          main: 'expo/AppEntry.js',
          scripts: { start: 'expo start', ios: 'expo start --ios', android: 'expo start --android' },
          dependencies: {
            expo: '~52.0.0',
            'expo-secure-store': '~14.0.0',
            react: '18.3.1',
            'react-native': '0.76.5',
          },
        },
        null,
        2
      ),
    },
    {
      path: 'app.json',
      content: JSON.stringify(
        { expo: { name: input.projectName, slug: pkg, version: '1.0.0', userInterfaceStyle: 'automatic' } },
        null,
        2
      ),
    },
  ];
}

function sqlTypeToTs(sqlType: string): string {
  const t = sqlType.toUpperCase();
  if (/INT|DECIMAL|NUMERIC|REAL|FLOAT|DOUBLE/.test(t)) return 'number';
  if (/BOOL/.test(t)) return 'boolean';
  return 'string';
}

function sqlTypeToSwift(sqlType: string): string {
  const t = sqlType.toUpperCase();
  if (/INT/.test(t)) return 'Int';
  if (/DECIMAL|NUMERIC|DOUBLE|REAL|FLOAT/.test(t)) return 'Decimal';
  if (/BOOL/.test(t)) return 'Bool';
  return 'String';
}

function sqlTypeToKotlin(sqlType: string): string {
  const t = sqlType.toUpperCase();
  if (/INT/.test(t)) return 'Long';
  if (/DECIMAL|NUMERIC|DOUBLE|REAL|FLOAT/.test(t)) return 'Double';
  if (/BOOL/.test(t)) return 'Boolean';
  return 'String';
}

function buildDomainTsModels(tables: Record<string, TableSchemaInfo>): string {
  const entries = Object.entries(tables);
  if (entries.length === 0) {
    return `export interface DomainItem {\n  id: string;\n  title: string;\n  status: string;\n  created_at: string;\n}\n`;
  }
  return entries
    .map(([table, info]) => {
      const name = toPascalCase(table);
      const cols = Object.entries(info.columns)
        .map(([c, t]) => `  ${c}: ${sqlTypeToTs(t)};`)
        .join('\n');
      return `export interface ${name}Record {\n${cols}\n}`;
    })
    .join('\n\n') + '\n';
}

function buildSwiftDomainModels(tables: Record<string, TableSchemaInfo>): string {
  const entries = Object.entries(tables);
  const body =
    entries.length === 0
      ? `public struct DomainItem: Codable, Identifiable, Sendable {\n  public let id: String\n  public let title: String\n}`
      : entries
          .map(([table, info]) => {
            const name = toPascalCase(table);
            const cols = Object.entries(info.columns)
              .map(([c, t]) => `  public let ${c}: ${sqlTypeToSwift(t)}`)
              .join('\n');
            return `public struct ${name}Record: Codable, Sendable {\n${cols}\n}`;
          })
          .join('\n\n');
  return `import Foundation\n\n${body}\n`;
}

function buildKotlinDomainModels(androidPkg: string, tables: Record<string, TableSchemaInfo>): string {
  const entries = Object.entries(tables);
  const body =
    entries.length === 0
      ? `data class DomainItem(val id: String, val title: String, val status: String)`
      : entries
          .map(([table, info]) => {
            const name = toPascalCase(table);
            const cols = Object.entries(info.columns)
              .map(([c, t]) => `  val ${c}: ${sqlTypeToKotlin(t)}`)
              .join(',\n');
            return `data class ${name}Record(\n${cols}\n)`;
          })
          .join('\n\n');
  return `package ${androidPkg}.domain\n\n${body}\n`;
}

function buildWebViteStackFiles(input: TerminalExportInput, pkg: string): TerminalExportFile[] {
  const isVue = input.frontendFramework === 'vue3-vite';
  const routes = input.apiRoutes ?? ['GET /api/health'];
  const tsModels = buildDomainTsModels(input.tables ?? {});
  const apiClient = `import type * as Models from '../domain/models';\n\nconst API_BASE = import.meta.env.VITE_API_BASE_URL || '';\n\nexport const DISCOVERED_API_ROUTES = ${JSON.stringify(routes, null, 2)} as const;\n\nexport async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {\n  const res = await fetch(\`\${API_BASE}\${path}\`, {\n    ...init,\n    headers: { 'content-type': 'application/json', 'x-request-id': crypto.randomUUID(), ...(init?.headers ?? {}) },\n    signal: AbortSignal.timeout(8000),\n  });\n  if (!res.ok) throw new Error(\`HTTP \${res.status}\`);\n  return (await res.json()) as T;\n}\n\nexport type _DomainModels = typeof Models;\n`;

  if (isVue) {
    return [
      {
        path: 'package.json',
        content: JSON.stringify(
          {
            name: `${pkg}-vue3-vite`,
            version: '1.0.0',
            private: true,
            type: 'module',
            scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' },
            dependencies: { vue: '^3.5.13' },
            devDependencies: { '@vitejs/plugin-vue': '^5.2.1', tailwindcss: '^4.0.0', typescript: '^5.8.0', vite: '^6.2.0' },
          },
          null,
          2
        ),
      },
      {
        path: 'vite.config.ts',
        content: `import { defineConfig } from 'vite';\nimport vue from '@vitejs/plugin-vue';\n\nexport default defineConfig({\n  plugins: [vue()],\n  server: { proxy: { '/api': 'http://127.0.0.1:3000' } },\n});\n`,
      },
      { path: 'src/domain/models.ts', content: tsModels },
      { path: 'src/api/client.ts', content: apiClient },
      {
        path: 'src/App.vue',
        content: `<script setup lang="ts">\nimport { onMounted, ref } from 'vue';\nimport { apiRequest, DISCOVERED_API_ROUTES } from './api/client';\n\nconst health = ref<string>('checking...');\nonMounted(async () => {\n  try {\n    const data = await apiRequest<{ status?: string }>('/api/health');\n    health.value = data.status ?? 'ok';\n  } catch {\n    health.value = 'offline (start backend on :3000)';\n  }\n});\n</script>\n\n<template>\n  <main class="min-h-screen p-8 max-w-5xl mx-auto space-y-6">\n    <h1 class="text-3xl font-bold">${input.projectName}</h1>\n    <p class="text-sm opacity-80">Backend Health: {{ health }} · Wired Routes: {{ DISCOVERED_API_ROUTES.length }}</p>\n  </main>\n</template>\n`,
      },
    ];
  }

  return [
    {
      path: 'package.json',
      content: JSON.stringify(
        {
          name: `${pkg}-react-vite`,
          version: '1.0.0',
          private: true,
          type: 'module',
          scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' },
          dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0', 'lucide-react': '^0.475.0' },
          devDependencies: { '@vitejs/plugin-react': '^4.3.4', tailwindcss: '^4.0.0', typescript: '^5.8.0', vite: '^6.2.0' },
        },
        null,
        2
      ),
    },
    {
      path: 'vite.config.ts',
      content: `import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\n\nexport default defineConfig({\n  plugins: [react()],\n  server: { proxy: { '/api': 'http://127.0.0.1:3000' } },\n});\n`,
    },
    { path: 'src/domain/models.ts', content: tsModels },
    { path: 'src/api/client.ts', content: apiClient },
    {
      path: 'src/App.tsx',
      content: `import { useEffect, useState } from 'react';\nimport { apiRequest, DISCOVERED_API_ROUTES } from './api/client';\n\nexport default function App() {\n  const [health, setHealth] = useState('checking...');\n  useEffect(() => {\n    apiRequest<{ status?: string }>('/api/health')\n      .then((d) => setHealth(d.status ?? 'ok'))\n      .catch(() => setHealth('offline (start backend on :3000)'));\n  }, []);\n  return (\n    <main className="min-h-screen p-8 max-w-5xl mx-auto space-y-6">\n      <h1 className="text-3xl font-bold">${input.projectName}</h1>\n      <p className="text-sm opacity-80">Backend Health: {health} · Wired Routes: {DISCOVERED_API_ROUTES.length}</p>\n    </main>\n  );\n}\n`,
    },
  ];
}

export function buildTerminalExportFiles(input: TerminalExportInput): TerminalExportBundle {
  const pkg = sanitizePackageSlug(input.slug || input.projectName);
  const pascal = toPascalCase(pkg);
  const spec = getTerminalProfileSpec(input.terminalFormFactor);
  const tables = input.tables ?? {};
  const apiRoutes = input.apiRoutes ?? [];
  const screenCtx = extractDomainScreenContext({
    projectName: input.projectName,
    tables,
    apiRoutes,
    tokensCss: input.tokensCss,
  });

  let files: TerminalExportFile[];
  if (input.terminalFormFactor === 'miniprogram') {
    const base = buildMiniProgramFiles(input, pkg).map((f) =>
      f.path === 'src/pages/index/index.tsx'
        ? { ...f, content: buildTaroInteractiveScreen(screenCtx) }
        : f
    );
    files = [
      ...base,
      { path: 'src/domain/models.ts', content: buildDomainTsModels(tables) },
      {
        path: 'src/domain/routes.ts',
        content: `export const BACKEND_API_ROUTES = ${JSON.stringify(apiRoutes, null, 2)} as const;\n`,
      },
    ];
  } else if (input.terminalFormFactor === 'native-ios') {
    const base = buildNativeIosFiles(input, pascal).map((f) =>
      f.path === 'Sources/Presentation/HomeView.swift'
        ? { ...f, content: buildSwiftInteractiveView(screenCtx) }
        : f
    );
    files = [
      ...base,
      { path: 'Sources/Domain/Models.swift', content: buildSwiftDomainModels(tables) },
    ];
  } else if (input.terminalFormFactor === 'native-android') {
    const androidPkg = `com.forgeflow.${pkg.replace(/[^a-z0-9]/g, '') || 'app'}`;
    const pkgPath = androidPkg.replace(/\./g, '/');
    const base = buildNativeAndroidFiles(input, pkg).map((f) =>
      f.path.endsWith('/MainActivity.kt')
        ? { ...f, content: buildAndroidInteractiveActivity(androidPkg, screenCtx) }
        : f
    );
    files = [
      ...base,
      { path: `app/src/main/java/${pkgPath}/domain/Models.kt`, content: buildKotlinDomainModels(androidPkg, tables) },
    ];
  } else if (input.terminalFormFactor === 'web') {
    files = buildWebViteStackFiles(input, pkg).map((f) =>
      f.path === 'src/App.tsx'
        ? { ...f, content: buildWebInteractiveAppTsx(screenCtx) }
        : f
    );
  } else {
    files = [
      ...buildCrossMobileFiles(input, pkg),
      { path: 'src/domain/models.ts', content: buildDomainTsModels(tables) },
    ];
  }

  if (input.tokensCss?.trim()) {
    files.push({ path: 'src/styles/design-tokens.css', content: input.tokensCss });
  }
  if (input.schemaSql?.trim()) {
    files.push({ path: 'docs/schema.sql', content: input.schemaSql });
  }
  if (input.specMd?.trim()) {
    files.push({ path: 'docs/02-spec.md', content: input.specMd });
  }
  files.push({
    path: 'README.md',
    content: `# ${input.projectName} — ${spec.label} 终端工程包\n\n本工程包由 ForgeFlow 按 **${spec.label}** 行业规范自动导出，已基于 S2/S4 实际表结构（${Object.keys(tables).length} 张表）与 API 契约（${apiRoutes.length} 条路由）自动生成强类型领域模型、请求适配器、安全存储与设计令牌。\n\n## 内置端规范摘要\n${spec.frontendStandards.map((s) => `- ${s}`).join('\n')}\n`,
  });

  const rootDirName = `${pkg}-${input.terminalFormFactor}`;
  return {
    terminalFormFactor: input.terminalFormFactor,
    terminalLabel: spec.label,
    archiveFilename: `${rootDirName}.tar.gz`,
    rootDirName,
    files,
  };
}

export async function exportTerminalArchiveBuffer(
  workspacePath: string,
  meta: Omit<TerminalExportInput, 'schemaSql' | 'specMd' | 'tokensCss' | 'tables' | 'apiRoutes'>
): Promise<{ filename: string; buffer: Buffer; fileCount: number; terminalLabel: string }> {
  const schemaAbs = path.join(workspacePath, '.pipeline/schema.sql');
  const specAbs = path.join(workspacePath, '.pipeline/02-spec.md');
  const tokensAbs = path.join(workspacePath, '.pipeline/design-tokens.css');
  const tables = extractSchemaSnapshot(workspacePath);
  const apiRoutes = extractApiRouteSnapshot(workspacePath);
  const bundle = buildTerminalExportFiles({
    ...meta,
    schemaSql: fs.existsSync(schemaAbs) ? fs.readFileSync(schemaAbs, 'utf8') : undefined,
    specMd: fs.existsSync(specAbs) ? fs.readFileSync(specAbs, 'utf8') : undefined,
    tokensCss: fs.existsSync(tokensAbs) ? fs.readFileSync(tokensAbs, 'utf8') : undefined,
    tables,
    apiRoutes,
  });

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-term-export-'));
  try {
    const stageDir = path.join(tmpBase, bundle.rootDirName);
    for (const file of bundle.files) {
      const abs = path.resolve(stageDir, file.path);
      if (!abs.startsWith(stageDir + path.sep)) {
        throw new Error(`Unsafe export path rejected: ${file.path}`);
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, file.content, 'utf8');
    }
    const tarAbs = path.join(tmpBase, bundle.archiveFilename);
    await execFileAsync('tar', ['-czf', tarAbs, '-C', tmpBase, bundle.rootDirName], {
      timeout: 15_000,
    });
    const buffer = fs.readFileSync(tarAbs);
    return {
      filename: bundle.archiveFilename,
      buffer,
      fileCount: bundle.files.length,
      terminalLabel: bundle.terminalLabel,
    };
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}
