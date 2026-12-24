/**
 * Isomorphic Security- & Performance-First Dynamic Framework & Architecture Catalog.
 * Browser- and Node-safe (zero `node:*` imports) shared by Vue Web UI and S1–S4 orchestrator.
 */
import type { TargetType } from '../types.js';
import { getTerminalProfileSpec, inferTerminalFormFactor, type TerminalFormFactor, type TerminalProfileSpec } from './terminal-standards.js';
import {
  resolveHardwareCryptoPolicy,
  type HardwareCryptoCapability,
  type HardwareCryptoPolicy,
  type HardwareCryptoTier,
} from './hardware-crypto-policy.js';
export {
  resolveHardwareCryptoPolicy,
  type HardwareCryptoCapability,
  type HardwareCryptoPolicy,
  type HardwareCryptoTier,
};

export type QualityTier = 'S' | 'A' | 'B';

export type FrontendFrameworkId =
  | 'auto' | 'vanilla-esm' | 'vue3-vite' | 'react-vite' | 'nextjs-app' | 'astro-islands' | 'svelte-kit'
  | 'expo-rn' | 'capacitor-hybrid' | 'taro-miniprogram' | 'uniapp-miniprogram' | 'flutter-mobile'
  | 'ios-swiftui' | 'android-compose' | 'electron-desktop' | 'tauri-desktop' | 'none';

export type BackendFrameworkId =
  | 'auto' | 'static-mock' | 'node-native' | 'hono-ts' | 'fastify-ts' | 'express-ts' | 'nestjs-ts'
  | 'python-fastapi' | 'rust-axum' | 'go-gin' | 'java-springboot';

export type DatabaseChoiceId = 'auto' | 'none-mock' | 'sqlite' | 'postgresql' | 'mysql';

export type UiLibraryId =
  | 'auto' | 'forgeflow-ui' | 'shadcn-ui' | 'shadcn-vue' | 'magic-aceternity' | 'element-plus' | 'naive-ui' | 'ant-design' | 'daisyui' | 'none';

export type CssLibraryId =
  | 'auto' | 'tailwindcss' | 'unocss' | 'daisyui-tailwind' | 'open-props-tokens' | 'css-modules' | 'pico-classless';

export type ArchitecturePatternId =
  | 'financial-zero-trust-ledger'
  | 'high-concurrency-edge-cqrs'
  | 'privacy-hardened-rbac'
  | 'zero-surface-static-edge'
  | 'hardened-modular-monolith';

export interface StackPreferences {
  frontendFramework?: FrontendFrameworkId;
  backendFramework?: BackendFrameworkId;
  database?: DatabaseChoiceId;
  uiLibrary?: UiLibraryId;
  cssLibrary?: CssLibraryId;
}

export interface StackRatingMeta {
  securityTier: QualityTier;
  performanceTier: QualityTier;
  securityNote: string;
  performanceNote: string;
  caution?: string;
}

export interface FrameworkOptionMeta<TId extends string> extends StackRatingMeta {
  id: TId;
  name: string;
  shortName: string;
  tagline: string;
  bestFor: string;
  keywords: RegExp | null;
  moduleLayout: string;
  abstractionRule: string;
}

export interface DatabaseOptionMeta extends StackRatingMeta {
  id: Exclude<DatabaseChoiceId, 'auto'>;
  name: string;
  shortName: string;
  tagline: string;
}

export interface UiLibraryOptionMeta extends StackRatingMeta {
  id: Exclude<UiLibraryId, 'auto'>;
  name: string;
  shortName: string;
  tagline: string;
  bestFor: string;
  compatibleFrontends: readonly Exclude<FrontendFrameworkId, 'auto'>[];
  keywords: RegExp | null;
  usesBuiltinUiKit: boolean;
  componentGuideline: string;
}

export interface CssLibraryOptionMeta extends StackRatingMeta {
  id: Exclude<CssLibraryId, 'auto'>;
  name: string;
  shortName: string;
  githubRepo: string;
  tagline: string;
  bestFor: string;
  requiresBuild: boolean;
  keywords: RegExp | null;
  stylingGuideline: string;
}

export interface ArchitecturePatternMeta {
  id: ArchitecturePatternId;
  name: string;
  shortName: string;
  tagline: string;
  securityTier: QualityTier;
  performanceTier: QualityTier;
  coreInvariants: string;
}

export interface StackAdvisory {
  code: string;
  severity: 'warning' | 'info';
  title: string;
  detail: string;
  recommendedPatch?: Partial<StackPreferences>;
  recommendedLabel?: string;
}

export type MobileSecurityTier = 'standard' | 'centralized-finance' | 'non-custodial-rust-core';

export interface RequirementProfile {
  carrier: string;
  workload: 'crud' | 'media-graphics' | 'ai-data' | 'high-concurrency';
  securityLevel: 'standard' | 'business-saas' | 'centralized-finance' | 'non-custodial-keys';
  dataShape: 'relational' | 'document-json' | 'fulltext-search' | 'vector-ai' | 'offline-local';
  hardwareCapability: 'online-only' | 'local-first' | 'native-hardware-tee';
  existingConstraints: string[];
}

export interface MobileSecurityBlueprint {
  tier: MobileSecurityTier;
  labelZh: string;
  labelEn: string;
  needsRustCore: boolean;
  summaryZh: string;
  summaryEn: string;
}

export interface ResolvedFrameworkPlan {
  frontend: FrameworkOptionMeta<Exclude<FrontendFrameworkId, 'auto'>>;
  backend: FrameworkOptionMeta<Exclude<BackendFrameworkId, 'auto'>>;
  database: DatabaseOptionMeta;
  uiLibrary: UiLibraryOptionMeta;
  cssLibrary: CssLibraryOptionMeta;
  architecture: ArchitecturePatternMeta;
  hardwareCrypto: HardwareCryptoPolicy;
  requirementProfile: RequirementProfile;
  mobileSecurity: MobileSecurityBlueprint | null;
  outOfWhitelistTopics: string[];
  terminalFormFactor: TerminalFormFactor;
  terminalProfile: TerminalProfileSpec;
  usesBuiltinUiKit: boolean;
  isStaticMockOnly: boolean;
  securityScore: number;
  performanceScore: number;
  selectionRationale: string;
  advisories: StackAdvisory[];
  inferred: { frontend: boolean; backend: boolean; database: boolean; uiLibrary: boolean; cssLibrary: boolean };
  promptBlock: string;
  charterBlock: string;
}

type FwTuple<T extends string> = readonly [
  T, string, string, string, string, RegExp | null, string, string,
  QualityTier, QualityTier, string, string, string?,
];

const mkFw = <T extends string>(rows: readonly FwTuple<T>[]): readonly FrameworkOptionMeta<T>[] =>
  rows.map(([id, name, shortName, tagline, bestFor, keywords, moduleLayout, abstractionRule, securityTier, performanceTier, securityNote, performanceNote, caution]) => ({
    id, name, shortName, tagline, bestFor, keywords, moduleLayout, abstractionRule,
    securityTier, performanceTier, securityNote, performanceNote, ...(caution ? { caution } : {}),
  }));

export const FRONTEND_FRAMEWORKS = mkFw<Exclude<FrontendFrameworkId, 'auto'>>([
  ['vanilla-esm', '原生 ES Modules + CSS Tokens（零构建极速）', '原生 ESM', '零打包依赖、秒级启动、直接复用 ForgeFlow 120fps 动效与 WebGL 引擎', '品牌官网、交互展示页、高稳态轻量 Web 应用', /原生\s*js|vanilla|零依赖|无框架|纯\s*html/i,
    '`public/domain/*.js`（纯业务规则）、`public/adapters/*.js`（API/Mock/Storage）、`public/state/*.js`（状态机）、`public/ui/*.js`（视图组件 <=300 行）',
    '视图层严禁直接操作 `fetch`/`localStorage`；通过 `adapters/` 抽象数据端口，使用 XSS 安全的 DOM 工厂函数渲染',
    'S', 'S', '零三方打包依赖与最小供应链攻击面，天然兼容严格 CSP', '零框架运行时开销，首屏与 120fps 动效表现极佳'],
  ['vue3-vite', 'Vue 3 (<script setup>) + TypeScript + Vite + Tailwind', 'Vue 3', '响应式组合式 API、高内聚 Composables 与清晰组件边界', '中大型 Web 应用、管理工作台、交互式工具产品', /\bvue\b|vue\s*3|nuxt|pinia|element\s*plus|naive\s*ui/i,
    '`src/domain/`、`src/services/`、`src/composables/`、`src/components/`、`src/views/`',
    '全部组件采用 `<script setup lang="ts">`，业务逻辑下沉至 `composables/` 与 `domain/`，禁止在模板中写复杂计算或直接使用 `v-html`',
    'A', 'A', '模板默认自动转义，严禁使用 `v-html` 与未校验动态 URL', '编译期响应式优化，包体适中且易做路由按需分包'],
  ['react-vite', 'React 19 + TypeScript + Vite + Tailwind', 'React + Vite', '声明式组件树、自定义 Hooks 抽象与庞大生态兼容', '现代 SaaS 应用、复杂交互前端与组件库驱动产品', /\breact\b|shadcn|radix|zustand|tanstack/i,
    '`src/domain/`、`src/adapters/`、`src/hooks/`、`src/components/`、`src/features/`',
    '按 Feature 垂直拆分模块，严格分离容器/状态 Hook 与纯展示组件，禁止 `dangerouslySetInnerHTML` 与巨型单文件组件',
    'A', 'A', 'JSX 默认转义，需严格禁用 `dangerouslySetInnerHTML` 并管控依赖链', '虚拟 DOM 并发调度成熟，复杂状态需配合 memo 与虚拟列表'],
  ['nextjs-app', 'Next.js App Router + TypeScript + Tailwind', 'Next.js', '全栈 SSR/RSC 首屏极速与 SEO 友好架构', '内容营销官网、SEO 敏感产品、一体化全栈 Web 平台', /\bnext\.?js\b|app\s*router|\brsc\b|server\s*components|\bssr\b/i,
    '`app/`、`src/domain/`、`src/server/`、`src/components/`、`src/lib/`',
    '默认 Server Components，仅将交互叶子节点标记 `"use client"`；所有输入边界在服务端做 Schema 校验',
    'A', 'A', '服务端组件隔离敏感逻辑，须严格校验 Server Actions 边界与鉴权', 'SSR/RSC 首屏快，需避免过度水合客户端组件'],
  ['astro-islands', 'Astro Islands + TypeScript + Tailwind', 'Astro', '默认零 JS 极致首屏性能 + 按需水合交互孤岛', '品牌官网、文档站、博客、营销落地页', /\bastro\b|静态博客|文档站|islands\s*architecture/i,
    '`src/layouts/`、`src/sections/`、`src/islands/`、`src/data/`、`src/styles/`',
    '静态内容零客户端 JS，交互模块通过独立 Island 组件隔离，保持极小 Bundle 与满分 Core Web Vitals',
    'S', 'S', '默认零客户端脚本攻击面，最易达到满分严格 CSP', '默认零 JS 交付，Core Web Vitals 与 TTFB 表现顶级'],
  ['svelte-kit', 'Svelte 5 (Runes) + SvelteKit + TypeScript', 'SvelteKit', '编译期细粒度响应、极小运行时与丝滑内置过渡', '高帧率交互应用、轻量全栈工具与创意展示站', /\bsvelte\b|sveltekit/i,
    '`src/lib/domain/`、`src/lib/stores/`、`src/lib/components/`、`src/routes/`',
    '使用 `$state`/`$derived` 显式管理状态，领域计算与 UI 组件解耦',
    'A', 'S', '默认模板转义，严禁 `{@html}` 渲染不可信内容', '编译期去虚拟 DOM，运行时体积与内存占用极低'],
  ['expo-rn', 'Expo (React Native) + TypeScript', 'Expo RN', 'iOS / Android 跨端原生体验与统一导航手势', '移动端 App（iOS / Android）', /\bexpo\b|react\s*native|移动端|\bios\b|\bandroid\b|手机\s*app/i,
    '`app/src/domain/`、`app/src/api-client.ts`、`app/src/state.ts`、`app/src/components/`、`app/src/screens/`',
    '统一 44pt 触控热区与 SafeArea 适配，长列表虚拟化，网络请求与离线状态通过独立适配器隔离，敏感凭据走 SecureStore',
    'A', 'A', '启用 Hermes 字节码与 SecureStore 加密凭据，严禁明文存储密钥', '原生视图渲染 + Hermes 预编译，常规业务流畅；高频行情需节流'],
  ['capacitor-hybrid', 'Capacitor Hybrid (WebView 混合开发 App)', 'Capacitor Hybrid', 'Web 应用原生容器化、受控 JSBridge 白名单与双端安全区适配', 'H5 转原生、内容/活动混合开发 App', /\bcapacitor\b|\bcordova\b|hybrid\s*混合|混合开发\s*app|jsbridge/i,
    '`capacitor.config.ts`、`src/bridge/native-bridge.ts`、`src/domain/`、`src/ui/`',
    '严禁 `allowNavigation: ["*"]` 与无 origin 校验的 `postMessage`；配置 `viewport-fit=cover` + `env(safe-area-inset-*)` 与离线兜底页',
    'B', 'B', 'WebView JSBridge 攻击面较大，易受调试/注入影响', 'WebView 渲染与桥接通信存在开销，高频交互帧率弱于原生/Flutter',
    '金融交易或高频交互场景不建议 WebView 混合壳，优先切换 Flutter 或双端原生'],
  ['electron-desktop', 'Electron + TypeScript 桌面客户端', 'Electron 桌面', '跨 macOS / Windows 桌面体验、强隔离沙箱进程模型与受控 IPC 桥接', '重交互桌面工作台、音视频与本地文件工具', /\belectron\b|electron\s*桌面/i,
    '`electron/main.ts`、`electron/preload.ts`、`src/domain/`、`src/renderer/`',
    '强制 `nodeIntegration: false` / `contextIsolation: true` / `sandbox: true`，`contextBridge` 仅暴露白名单方法，外链限制 `https:`/`mailto:`',
    'B', 'B', '内置完整 Chromium 与 Node 运行时，需严格配置沙箱与 IPC 白名单防 RCE', '安装包大、常驻内存占用显著高于 Tauri',
    'Electron 体积与攻击面较大，无重度 Node 原生插件依赖时建议优先切换 Tauri v2 (Rust)'],
  ['tauri-desktop', 'Tauri v2 (Rust + Web) 轻量桌面客户端', 'Tauri 桌面', '极小安装包、Rust 原生能力与 Capabilities 最小权限安全模型', '高性能轻量桌面工具、开发者客户端', /\btauri\b|桌面客户端|桌面端应用|mac\s*桌面应用|windows\s*桌面客户端/i,
    '`src-tauri/tauri.conf.json`、`src-tauri/capabilities/`、`src-tauri/src/`、`src/`',
    '强制非空 CSP 与最小权限 `capabilities/*.json`（禁止通配 Shell/全盘 FS 权限），退出时优雅关闭本地存储',
    'S', 'S', 'Rust 核心 + Capabilities 细粒度最小权限模型 + 强制非空 CSP', '复用系统 WebView，安装包与内存占用较 Electron 降低约一个数量级'],
  ['taro-miniprogram', 'Taro 4 (React/TS) 小程序（微信 / 支付宝 / 抖音）', 'Taro 小程序', '主包 <=2MB 分包治理、胶囊按钮避让、差量 setData 与多端小程序编译', '微信小程序、支付宝小程序、抖音小程序与多端轻应用', /微信小程序|支付宝小程序|抖音小程序|小程序|\btaro\b|\bwxml\b|\bwxss\b|mini[\s-]?program/i,
    '`src/app.config.ts`（主包 + `subPackages` + `tabBar`）、`src/domain/`、`src/adapters/wx-request.ts`、`src/pages/`、`src/subpackages/`、`src/components/`',
    '严禁依赖浏览器 DOM/Window API；主包 <=2MB 强制分包与按需注入；顶部导航动态避让微信右上角胶囊；`setData` 仅传最小差量路径',
    'A', 'A', '宿主域名白名单与关闭上传 SourceMap 保障安全基线', '遵循 <=2MB 主包分包与最小差量 setData 即可稳定流畅'],
  ['uniapp-miniprogram', 'UniApp (Vue 3 + TS) 多端小程序与 H5', 'UniApp 小程序', 'Vue 3 `<script setup>` 语法一套代码编译微信小程序 / H5 / App', 'Vue 生态微信小程序、多端营销与交易小程序', /uni-?app|uniapp/i,
    '`src/pages.json`（路由与 `subPackages`）、`src/domain/`、`src/services/request.ts`、`src/stores/`、`src/pages/`、`src/components/`',
    '全量使用 `uni.*` 跨端 API 适配器，严禁直调浏览器 `window`/`document`；主包 <=2MB 分包并适配状态栏/胶囊/底部安全区',
    'A', 'A', '宿主沙箱与请求白名单约束，敏感签名严禁下发小程序端', '按需分包与差量更新，多端一致性高'],
  ['flutter-mobile', 'Flutter (Dart) 跨端原生高性能 App', 'Flutter', 'Impeller/Skia 自绘 120fps 一致体验、Clean Architecture 与强类型状态管理', '高性能视觉一致 iOS / Android 跨端 App', /\bflutter\b|\bdart\b/i,
    '`lib/domain/`、`lib/data/`、`lib/presentation/`',
    '长列表强制 `ListView.builder` 懒加载，优先 `const` Widget 减少重建，敏感存储走 `flutter_secure_storage`',
    'A', 'S', 'AOT 编译为原生机器码，逆向门槛显著高于 JS 桥接方案', 'Impeller 自绘引擎 120fps 稳定，非常适合盘口/K 线等高频 UI'],
  ['ios-swiftui', '原生 iOS (SwiftUI + Swift Concurrency)', '原生 iOS', '严格遵循 Apple HIG、@MainActor 并发安全与 Keychain 硬件级加密', '原生 iPhone / iPad 高品质应用', /原生\s*ios|\bswiftui\b|\buikit\b|ios\s*原生|iphone\s*原生/i,
    '`Sources/Domain/`、`Sources/Data/`（URLSession + Keychain）、`Sources/Presentation/`（MVVM `@Observable` + SwiftUI Views）',
    'UI 更新严格 `@MainActor`，异步采用 `async/await` 结构化并发与 `[weak self]` 防循环引用，凭据只存 Keychain Services',
    'S', 'S', 'Secure Enclave Keychain + 原生编译 + 系统级 ATS 强安全保障', '原生渲染与 Swift Concurrency 性能、能效与流畅度天花板'],
  ['android-compose', '原生 Android (Kotlin + Jetpack Compose · Material 3)', '原生 Android', 'Material 3 设计语言、StateFlow 单向数据流与 Room + Keystore 安全存储', '原生 Android 手机与平板应用', /原生\s*android|安卓原生|jetpack\s*compose|android\s*原生|\bkotlin\s+app\b/i,
    '`app/src/main/java/.../domain/`、`data/`（Room + EncryptedSharedPreferences）、`ui/`（Compose + ViewModel StateFlow）',
    '遵循 UDF 单向数据流与 State Hoisting，`LazyColumn` 必配稳定 key，适配 Edge-to-Edge WindowInsets 与 R8 混淆',
    'S', 'S', 'StrongBox Keystore + R8 代码混淆 + 编译期强类型并发安全', '原生 ART + Jetpack Compose 单向数据流，长列表与高刷表现顶级'],
  ['none', '无前端界面（纯 API / 后台服务）', '纯后端', '专注接口契约、数据一致性与高并发吞吐', 'REST / RPC 微服务、任务调度、网关服务', /纯后端|无前端|headless|微服务|纯\s*api/i,
    '无需前端目录，专注服务端模块分层与 OpenAPI 契约',
    '通过清晰的 DTO/Schema 契约与错误码对外暴露能力',
    'S', 'S', '无浏览器端 XSS/CSRF 攻击面，全部边界聚焦服务端强校验', '零前端资源开销，算力专注核心接口吞吐与低延迟'],
]);

export const BACKEND_FRAMEWORKS = mkFw<Exclude<BackendFrameworkId, 'auto'>>([
  ['static-mock', '纯前端 Mock 适配器（无需后端服务）', '纯前端 Mock', '客户端 Repository 抽象 + 本地持久化，零后端部署负担', '官网展示页、交互原型、纯静态工具页', /不要后端|无后端|无需后端|纯\s*web|纯页面|纯前端|数据可以\s*mock|mock\s*数据|static\s*only|no\s*backend/i,
    '`public/mocks/`、`public/adapters/mock-*-repository.js`、`public/state/`',
    '即使采用 Mock 数据也必须通过 Repository 接口封装，未来接入真实后端只需替换适配器而零改 UI',
    'S', 'S', '零服务端暴露面与零数据库泄露风险（仅适用于非交易/非真实数据场景）', 'CDN 边缘直出，毫秒级加载与近乎无限读并发'],
  ['node-native', 'Node.js 22 原生 HTTP + node:sqlite（零依赖稳态）', 'Node Native', '零三方框架漏洞、内置 SQLite WAL、最快冷启动与沙箱稳定性', '轻量全栈应用、本地优先工具、高可靠内部系统', /node\s*原生|零依赖后端|node:http|node:sqlite/i,
    '`src/domain/`、`src/repositories/`、`src/cache.mjs` & `src/resilience.mjs`、`src/routes/`、`src/server.mjs`',
    '路由层严禁写 SQL 与业务分支；所有存储、缓存、事件通过 Port 接口注入，支持单测独立运行',
    'S', 'A', '零三方 Web 框架供应链漏洞，沙箱可验证性与稳定性极高', '冷启动极快、常规吞吐优异；CPU 密集与多核写并发弱于 Go/Rust'],
  ['hono-ts', 'Hono + TypeScript + Zod', 'Hono', '超轻量 Web Standard 路由、端到端类型推导与边缘兼容', '现代 TypeScript API、Cloudflare Workers / Node 通用后端', /\bhono\b|cloudflare\s*workers|edge\s*api/i,
    '`src/domain/`、`src/services/`、`src/repositories/`、`src/routes/*.ts`、`src/middleware/`',
    '使用 Zod 统一请求校验与错误格式化，子路由按业务聚合根拆分并注入 Service 实例',
    'S', 'A', '强类型 + Zod 严格输入边界校验，依赖极简攻击面小', '极轻路由内核，冷启动与边缘/Node 吞吐优于传统 Express'],
  ['fastify-ts', 'Fastify + TypeScript + JSON Schema', 'Fastify', '高性能插件化架构、原生 Schema 序列化加速与结构化日志', '高吞吐 Node.js API 与企业级后端服务', /\bfastify\b/i,
    '`src/plugins/`、`src/modules/<feature>/`、`src/shared/`',
    '采用 Fastify Plugin 封装边界，按业务域垂直分模块，所有接口声明显式输入/输出 Schema',
    'A', 'S', '强制 JSON Schema 输入/输出校验，有效拦截畸形载荷与字段越权', 'fast-json-stringify 预编译加速，Node 生态吞吐领先'],
  ['express-ts', 'Express + TypeScript', 'Express', '成熟稳定的中间件生态与极低团队上手成本', '传统 Node.js Web 服务与存量团队协作项目', /\bexpress\b/i,
    '`src/routes/`、`src/controllers/`、`src/services/`、`src/repositories/`、`src/middleware/`',
    '严格三层解耦（Controller 仅做参数与响应映射，Service 承载业务编排，Repository 负责数据持久化）',
    'B', 'B', '无内置强 Schema 校验与现代安全默认项，依赖人工中间件补齐', '异步错误与序列化开销高于 Fastify/Hono/Go/Rust',
    '新建项目建议优先升级至 Hono / Fastify（TS）或 Go / Rust，以获得更强边界校验与更高吞吐'],
  ['nestjs-ts', 'NestJS (TypeScript Modular DI)', 'NestJS', '强约束依赖注入、模块化域隔离与企业级可维护性', '复杂多域企业后端、多人协作中台系统', /\bnest\.?js\b|nestjs/i,
    '`src/modules/<domain>/`（module/controller/service/repository/dto）、`src/common/`',
    '禁止跨模块直接访问他域数据库表，模块间仅通过导出 Service 接口通信',
    'A', 'A', '强分层 DI 与 Guard/Pipe 机制统一鉴权和校验边界', '架构规范度高，DI 启动与内存开销略高于轻框架'],
  ['python-fastapi', 'Python 3.12 + FastAPI + Pydantic v2', 'FastAPI', '自动 OpenAPI 文档、强类型数据校验与 AI/数据生态无缝衔接', 'AI 应用后端、数据服务、Python 团队主力后端', /\bfastapi\b|\bpython\b|pydantic|uvicorn|\bdjango\b|\bflask\b/i,
    '`app/domain/`、`app/schemas/`、`app/repositories/`、`app/services/`、`app/api/routes/`、`app/core/`',
    '利用 FastAPI `Depends` 注入仓储与服务，严格分离 ORM/SQL 模型与 Pydantic API Schema',
    'A', 'A', 'Pydantic v2 强类型校验有效防脏数据与注入，注意防范异步阻塞', 'Rust 内核 Pydantic 加速明显；极高并发尾延迟弱于 Go/Rust'],
  ['rust-axum', 'Rust + Axum + SQLx + Tokio（内存安全超低延迟核心）', 'Rust (Axum)', '编译期内存与并发安全、零 GC 停顿、微秒级尾延迟与单二进制交付', '撮合引擎、实时风控拦截、高频行情网关与金融核心数据层', /\brust\b|\baxum\b|\bactix\b|\btokio\b|撮合引擎|超低延迟/i,
    '`src/domain/`（NewType 强类型与定点整数）、`src/risk/`、`src/repository/`（SQLx 编译期校验 SQL）、`src/handlers/`、`src/main.rs`',
    '所有金额/数量使用定点整数或 `rust_decimal`（严禁 `f64`）；SQLx 编译期校验参数化查询；严禁 `unwrap()` 处理外部输入，统一显式错误类型',
    'S', 'S', '编译期所有权模型杜绝空指针/数据竞争/内存越界，静态二进制极小攻击面', '零 GC 抖动与微秒级确定性 P99，金融核心与网关性能天花板'],
  ['go-gin', 'Go 1.23 + Gin / net/http (Clean Layout)', 'Go (Gin)', '极低内存占用、原生高并发 Goroutine 与单二进制交付', '高并发网关、金融订单/账本服务、基础架构与低延迟核心 API', /\bgolang\b|\bgo\s+gin\b|\bgin\b|\bchi\b|\bfiber\b|go\s*后端/i,
    '`cmd/server/main.go`、`internal/domain/`、`internal/service/`、`internal/repository/`、`internal/handler/`、`internal/middleware/`',
    '依赖倒置：在 `domain/` 定义 Repository Interface，在 `repository/` 实现持久化，所有 I/O 传递 `context.Context`',
    'S', 'S', '强静态类型免疫原型污染，单二进制极简依赖显著降低供应链风险', 'Goroutine 轻量高并发与低内存占用，毫秒级稳定 P99 吞吐'],
  ['java-springboot', 'Java 21 + Spring Boot 3 (Clean Modular)', 'Spring Boot', '金融级强事务、完善审计与分布式企业中间件生态', '重合规金融交易、银行清算、复杂分布式事务与企业中台', /\bspring\s*boot\b|\bjava\b|spring\s*cloud/i,
    '`src/main/java/.../domain/`、`.../application/`、`.../infrastructure/`、`.../interfaces/`',
    '使用 Record DTO + Jakarta Validation 强校验入口，核心写路径标注 `@Transactional` 并配合乐观锁 `@Version`',
    'S', 'A', '成熟的企业级安全/审计/RBAC/金融合规生态（Spring Security）', '虚拟线程高吞吐稳态优异；冷启动与内存占用高于 Go/Rust'],
]);

export const DATABASE_CHOICES: readonly DatabaseOptionMeta[] = [
  {
    id: 'none-mock', name: '无数据库（客户端 Mock / localStorage）', shortName: '无 DB (Mock)',
    tagline: '纯前端演示与静态站，零持久化运维负担',
    securityTier: 'S', performanceTier: 'A',
    securityNote: '无服务端数据库暴露面（禁止承载真实资金、用户凭据或敏感业务数据）',
    performanceNote: '本地读写零网络往返，容量受浏览器配额限制',
  },
  {
    id: 'sqlite', name: 'SQLite (WAL 模式 · 零运维嵌入式)', shortName: 'SQLite WAL',
    tagline: '单机高可靠 ACID 事务、零外部依赖立即可跑',
    securityTier: 'A', performanceTier: 'A',
    securityNote: '文件权限 0600 + WAL + `trusted_schema=OFF` + 全参数化 SQL 安全稳健',
    performanceNote: '单机读性能极强，但单写者锁模型不适合多节点高并发资金写入',
  },
  {
    id: 'postgresql', name: 'PostgreSQL（生产级关系数据库）', shortName: 'PostgreSQL',
    tagline: '多节点并发、行级锁严格事务、复合索引与 JSONB 扩展能力',
    securityTier: 'S', performanceTier: 'S',
    securityNote: '原生 RLS 行级安全、细粒度 RBAC、`DECIMAL` 账本精度与强 ACID 隔离',
    performanceNote: 'MVCC 多版本高并发写入、复合/部分索引与读写分离扩展能力顶级',
  },
  {
    id: 'mysql', name: 'MySQL 8 (InnoDB · 国内主流关系库)', shortName: 'MySQL 8',
    tagline: '生态极成熟、主从复制与云 RDS 开箱即用',
    securityTier: 'A', performanceTier: 'S',
    securityNote: 'InnoDB 强事务与参数化查询安全可靠，需显式启用严格 SQL 模式',
    performanceNote: '高并发读写与国内云托管运维成熟，复杂分析与向量扩展弱于 PostgreSQL',
  },
];

export const UI_LIBRARIES: readonly UiLibraryOptionMeta[] = (
  [
    ['forgeflow-ui', '内置 ForgeFlow UI + Lucide 风格图标库（零依赖开箱即用）', '内置 UI Kit', '受 shadcn/ui、Radix、Lucide、Sonner 启发，离线沙箱 100% 同构可用', '原生 ESM / 快速高保真原型与免构建 Web 应用',
      ['vanilla-esm', 'astro-islands', 'vue3-vite', 'react-vite', 'nextjs-app', 'svelte-kit', 'capacitor-hybrid', 'electron-desktop', 'tauri-desktop'], /内置组件|forgeflow\s*ui|零依赖组件|ui-kit/i, true,
      '直接复用内置 `/ui-kit.css` + `/ui-kit.js`（`.ff-btn`/`.ff-card`/`.ff-badge`/`.ff-input`/`.ff-table`/`.ff-kpi`/`<i data-ff-icon="shield-check"></i>`/`ForgeFlowUI.toast`/`openOverlay`/`[data-ff-accordion]`），严禁用手写粗糙 SVG 或 Emoji 替代矢量图标',
      'S', 'S', '零外部依赖、全 XSS 安全 DOM 工厂构建，兼容严格 CSP', '超轻量离线同构 CSS/JS，首屏零额外网络请求'],
    ['shadcn-ui', 'shadcn/ui + Radix Primitives + Tailwind + Lucide', 'shadcn/ui', '开源可复制源码组件标准（v0/Lovable 同款），完全可控且 AI 友好', 'React / Next.js 现代 SaaS、工作台与高定产品',
      ['react-vite', 'nextjs-app', 'electron-desktop', 'tauri-desktop'], /shadcn(?!-vue)|radix\s*ui|lucide-react/i, true,
      '遵循 shadcn/ui 源码所有权架构：基础原语拆在 `src/components/ui/`，统一绑定 CSS 变量 Tokens 与 Lucide 图标（离线沙箱同时提供 `/ui-kit.css` + `/ui-kit.js` 兜底）',
      'S', 'S', '源码完全自有可审计，Radix 无障碍焦点与键盘语义完备', '按组件按需打包，零冗余运行时体积'],
    ['shadcn-vue', 'shadcn-vue + Reka UI (Radix Vue) + Tailwind + Lucide', 'shadcn-vue', 'Vue 3 无头无障碍原语 + 完全透明的 Tailwind 组件源码', 'Vue 3 现代应用、设计系统驱动产品',
      ['vue3-vite', 'electron-desktop', 'tauri-desktop'], /shadcn-vue|reka\s*ui|radix-vue/i, true,
      '采用 Reka UI 无头无障碍语义 + `src/components/ui/` 可组合 `<script setup>` 原子组件，结合 Design Tokens 统一主题与焦点管理',
      'S', 'S', '源码透明可控，无黑盒 DOM 注入风险', '极致 Tree-shaking，编译期零多余组件开销'],
    ['magic-aceternity', 'Magic UI + Aceternity 动效组件体系 + Lucide', 'Magic / Aceternity', '旗舰官网/产品发布页专属 Bento、光束边框、聚光卡片与微交互原语', '品牌官网、AI / Web3 / 开发者工具发布页与交互展厅',
      ['vanilla-esm', 'react-vite', 'nextjs-app', 'vue3-vite', 'astro-islands'], /magic\s*ui|aceternity|motion\s*primitives|framer\s*motion/i, true,
      '将 Bento 网格、光束卡片、聚光灯、数字滚动与 Built-in `ui-kit` + `motion-kit` 原语组合使用，严格遵守领域动效克制（仅动画 transform/opacity，单页最多 1 个 3D 舞台）',
      'A', 'A', '严守零外链 CDN 与 CSP 约束，禁用重度 JS 动画库', '强制 GPU 合成属性与离屏休眠，避免过度动效堆叠'],
    ['element-plus', 'Element Plus (Vue 3 企业中后台组件库)', 'Element Plus', '覆盖复杂表格、树形、日期选择、表单校验的成熟企业 Vue 3 套件', '企业中后台、ERP / CRM / 运营管理平台',
      ['vue3-vite'], /element\s*plus|element-plus|element\s*ui/i, true,
      '使用 Element Plus CSS 变量覆写主题色（`--el-color-primary` 对齐 `--ff-color-primary`），表格/表单封装成领域业务组件并做好权限与空态处理',
      'A', 'A', '成熟维护团队与定期安全补丁，注意关闭非受信任 HTML 提示框', '需按需导入与虚拟化大表格以控制包体和 DOM 节点'],
    ['naive-ui', 'Naive UI (Vue 3 轻量高颜值 TS 组件库)', 'Naive UI', '全 TypeScript 类型推导、精致暗黑/浅色主题与高性能虚拟列表', '开发者工具、现代 Vue 3 控制台与高密度仪表盘',
      ['vue3-vite'], /naive\s*ui|naive-ui/i, true,
      '通过 `NConfigProvider` `themeOverrides` 同步 Design Tokens，配合 `useMessage`/`useDialog` 实现无侵入反馈',
      'A', 'S', '全 TypeScript 类型约束，API 边界清晰', '原生虚拟列表与按需 Tree-shaking 性能优异'],
    ['ant-design', 'Ant Design 5 (React 企业级组件体系)', 'Ant Design', 'Design Token 驱动的企业级数据表格、表单与金融级中后台标准', '复杂 B 端 SaaS、金融风控、运营后台',
      ['react-vite', 'nextjs-app'], /ant\s*design|\bantd\b|procomponents/i, true,
      '通过 `ConfigProvider` `theme.token` 注入品牌主色、圆角与字号梯度，杜绝默认蓝紫模板味',
      'A', 'A', '企业级验证成熟，注意表单校验与表格列转义', 'CSS-in-JS 动态令牌与大数据量表格需开启虚拟滚动'],
    ['daisyui', 'DaisyUI + Tailwind CSS（轻量语义组件类）', 'DaisyUI', '纯 CSS 语义类（btn/card/drawer/modal），零额外 JS 运行时负担', '轻量落地页、静态站、Astro / 服务端渲染应用',
      ['vanilla-esm', 'astro-islands', 'svelte-kit', 'vue3-vite', 'react-vite', 'capacitor-hybrid', 'electron-desktop', 'tauri-desktop'], /daisy\s*ui|daisyui/i, true,
      '通过语义类与自定义 Theme Tokens 构建界面，交互状态优先使用原生 `<dialog>` / `<details>` 保持零冗余 JS',
      'S', 'S', '纯 CSS 零脚本运行时攻击面', '零 JS 组件开销，体积小、交互响应极快'],
    ['none', '不使用 UI 组件库（纯定制手写 CSS Tokens）', '无 UI 库', '100% 定制排版与原子样式，不注入内置 UI 组件样式，最大化视觉自由度', '纯艺术创意网站、极简编辑杂志、纯后端 API 项目',
      ['vanilla-esm', 'vue3-vite', 'react-vite', 'nextjs-app', 'astro-islands', 'svelte-kit', 'expo-rn', 'capacitor-hybrid', 'electron-desktop', 'tauri-desktop', 'none'], /不用\s*ui\s*库|不使用\s*ui\s*库|无\s*ui\s*库|纯手写\s*css|no\s*ui\s*lib/i, false,
      '不引入通用 UI 组件库，所有布局、卡片、按钮与图标均按 DESIGN.md 与 `.pipeline/design-tokens.css` 100% 定制手写',
      'S', 'S', '零三方 UI 依赖，完全自主可控', '零多余样式与脚本运行时，极限精简'],
  ] as const
).map(([id, name, shortName, tagline, bestFor, compatibleFrontends, keywords, usesBuiltinUiKit, componentGuideline, securityTier, performanceTier, securityNote, performanceNote]) => ({
  id, name, shortName, tagline, bestFor, compatibleFrontends, keywords, usesBuiltinUiKit, componentGuideline,
  securityTier, performanceTier, securityNote, performanceNote,
}));

export const CSS_LIBRARIES: readonly CssLibraryOptionMeta[] = (
  [
    ['tailwindcss', 'Tailwind CSS v4（原子化实用类 + CSS-first @theme）', 'Tailwind v4', 'tailwindlabs/tailwindcss', '现代前端事实标准，零运行时开销、与 shadcn/ui & Vite/Next/Astro 深度契合', 'React / Vue 3 / Next.js / Astro / Svelte 现代工程项目', true, /tailwind|\btw\b|tailwindcss/i,
      '使用 Tailwind CSS v4（`@import "tailwindcss";` + `@theme` 映射到 `--ff-color-*` Design Tokens），零构建沙盒/原型层以同源 Token + `/ui-kit.css` 保底（严禁依赖外链 CDN `<script>`）',
      'S', 'S', '构建期生成静态 CSS，零运行时脚本注入风险', '按需裁剪极小产物体积，零 JS CSS-in-JS 开销'],
    ['unocss', 'UnoCSS（按需极速原子化 CSS 引擎）', 'UnoCSS', 'unocss/unocss', '毫秒级按需编译、兼容 Tailwind 预设且支持 Attributify 与纯 CSS Icons', 'Vue 3 / Vite / Svelte 追求极致构建速度与高自由度的项目', true, /\bunocss\b|uno\s*css|attributify/i,
      '使用 UnoCSS `presetWind3` + 主题 tokens 对齐 `--ff-*` 变量，组件高频组合抽为 `shortcuts` 避免模板类串冗长',
      'S', 'S', '纯静态按需样式生成，兼容严格 CSP', '编译速度极快、产物极小且无运行时负担'],
    ['daisyui-tailwind', 'Tailwind CSS + DaisyUI（语义组件类 + 多主题引擎）', 'Tailwind + DaisyUI', 'saadeghi/daisyui', '在 Tailwind 原子类之上叠加语义化 `btn/card/modal/drawer` 类与一键换肤主题', '快速高颜值 SaaS、中后台、营销站与多主题切换应用', true, /daisy\s*ui|daisyui/i,
      '以 DaisyUI 语义组件类与主题变量承载结构，辅以 Tailwind 间距/栅格微调；在离线无构建预览中自动对齐 `/ui-kit.css` 语义类',
      'S', 'S', '无内联脚本，仅依赖 CSS 变量切换主题', '纯 CSS 方案，零额外运行时计算'],
    ['open-props-tokens', 'Open Props + 内置语义实用 CSS 层（零构建即跑）', 'Open Props Tokens', 'argyleink/open-props', '现代原生 CSS `@layer` + Open Props 比例尺变量 + 内置 `.ff-*` 栅格/卡片/间距实用类，无需打包器即可 100% 运行', '原生 ESM 零构建应用、离线沙箱极速交付与高保真原型直出', false, /open\s*props|css\s*tokens|原生\s*css|零构建\s*css/i,
      '按 `@layer tokens, base, utilities, components` 组织样式，复用 `/ui-kit.css` 内置语义实用类（`.ff-stack`/`.ff-row`/`.ff-grid-2`/`.ff-grid-3`/`.ff-card`/`.ff-btn`）与 `.pipeline/design-tokens.css` 变量',
      'S', 'S', '零三方构建链风险，原生 `@layer` 严格分层', '浏览器原生 CSS 变量解析，加载极快'],
    ['css-modules', 'CSS Modules / Scoped CSS（强局部作用域隔离）', 'CSS Modules', 'css-modules/css-modules', '编译期局部哈希类名，100% 杜绝全局样式冲突与级联污染', '大型企业中台、独立组件库与多人并行维护的前端工程', true, /css\s*modules|scoped\s*css|module\.css/i,
      '每个业务模块配独立 `*.module.css`（或 Vue `<style scoped>`），仅引用全局 Design Token 变量，严禁跨模块覆盖全局选择器',
      'S', 'S', '强作用域隔离防第三方样式注入串扰', '构建期静态哈希，零运行时开销'],
    ['pico-classless', 'Pico CSS（极简语义化 HTML 轻量样式库）', 'Pico CSS', 'picocss/pico', '超轻量（~10KB）语义 HTML 即美，天然支持明暗双色与优雅表单/排版', '文档站、极客工具、技术博客与简洁内容型产品', false, /\bpico\s*css\b|picocss|classless\s*css/i,
      '优先使用语义化 HTML 标签（`<header>/<main>/<article>/<dialog>/<details>`）与精简 Token 覆写，保持极低 CSS 体积与高可读性',
      'S', 'S', '极小静态 CSS，鼓励纯语义 HTML 降低脚本依赖', '约 10KB gzip 超轻量交付，首屏渲染极速'],
  ] as const
).map(([id, name, shortName, githubRepo, tagline, bestFor, requiresBuild, keywords, stylingGuideline, securityTier, performanceTier, securityNote, performanceNote]) => ({
  id, name, shortName, githubRepo, tagline, bestFor, requiresBuild, keywords, stylingGuideline,
  securityTier, performanceTier, securityNote, performanceNote,
}));

export const ARCHITECTURE_PATTERNS: readonly ArchitecturePatternMeta[] = [
  {
    id: 'financial-zero-trust-ledger',
    name: '零信任金融双录账本架构（行情/交易隔离 + 复式记账 + 防重放）',
    shortName: '金融双录账本',
    tagline: '复式不可变流水、定点高精度、幂等防双花、行情/交易通道物理隔离与防篡改审计链',
    securityTier: 'S',
    performanceTier: 'S',
    coreInvariants: '复式记账追加不可变流水（禁止直接覆写余额） · 金额强制定点整数/DECIMAL（严禁浮点） · 写请求强制 Idempotency-Key + 乐观锁 · 前置风控 + 行情/交易通道隔离 · T+0 实时对账 + 哈希链审计日志',
  },
  {
    id: 'high-concurrency-edge-cqrs',
    name: '高并发读写分离分层架构（CQRS + 单飞缓存 + Outbox 异步解耦）',
    shortName: '高并发 CQRS',
    tagline: '写路径强事务精简落库，读路径多级缓存 + 游标分页 + 限流背压，稳抗突发流量',
    securityTier: 'S',
    performanceTier: 'S',
    coreInvariants: '读写分离 + Singleflight 防击穿 + TTL 抖动防雪崩 · 复合索引 + 游标分页（零 N+1 / 零 SELECT *） · Transactional Outbox + 幂等消费 + DLQ · 令牌桶限流与优雅熔断降级',
  },
  {
    id: 'privacy-hardened-rbac',
    name: '隐私合规与多租户 RBAC 纵深防御架构',
    shortName: '隐私 RBAC 纵深',
    tagline: '字段级 AES-256-GCM 加密、盲索引检索、防 IDOR 越权校验与防篡改审计闭环',
    securityTier: 'S',
    performanceTier: 'A',
    coreInvariants: 'PII 应用层 AES-256-GCM 加密 + HMAC 盲索引 · 全接口 RBAC + tenant/owner 归属强校验（防 IDOR） · 哈希链审计日志 · 最小权限返回与敏感字段日志脱敏',
  },
  {
    id: 'zero-surface-static-edge',
    name: '零后端攻击面静态边缘架构（CDN 静态直出 + 严格 CSP）',
    shortName: '零攻击面静态',
    tagline: '无服务端状态、无数据库暴露、满分 Core Web Vitals 与严格离线 CSP 安全基线',
    securityTier: 'S',
    performanceTier: 'S',
    coreInvariants: '零服务端运行时漏洞与零 DB 泄露面 · 零外链 CDN 依赖与严格 CSP · 数据通过本地 Repository 适配器隔离 · 默认最小 JS 体积与 GPU 合成层动画',
  },
  {
    id: 'hardened-modular-monolith',
    name: '安全加固模块化单体架构（Ports & Adapters + 单文件 ≤300 行）',
    shortName: '加固模块化单体',
    tagline: '零循环依赖六边形分层、内置安全加固/单飞缓存/幂等与低运维复杂度稳态交付',
    securityTier: 'S',
    performanceTier: 'A',
    coreInvariants: 'UI/Routes → Services → Domain ← Adapters 单向依赖 · 100% 参数化 SQL + WAL ACID 事务 · 统一错误边界/限流/请求体上限/安全响应头 · 有界 LRU 缓存与 ETag/304',
  },
];

const ARCH_MAP = new Map<ArchitecturePatternId, ArchitecturePatternMeta>(
  ARCHITECTURE_PATTERNS.map((p) => [p.id, p])
);

const TIER_SCORE: Record<QualityTier, number> = { S: 96, A: 86, B: 68 };

const VALID_SETS = {
  fe: new Set<string>(['auto', ...FRONTEND_FRAMEWORKS.map((f) => f.id)]),
  be: new Set<string>(['auto', ...BACKEND_FRAMEWORKS.map((b) => b.id)]),
  db: new Set<string>(['auto', ...DATABASE_CHOICES.map((d) => d.id)]),
  ui: new Set<string>(['auto', ...UI_LIBRARIES.map((u) => u.id)]),
  css: new Set<string>(['auto', ...CSS_LIBRARIES.map((c) => c.id)]),
};

const MOBILE_OR_NONE_FE = new Set<string>([
  'none', 'expo-rn', 'capacitor-hybrid', 'taro-miniprogram', 'uniapp-miniprogram', 'flutter-mobile', 'ios-swiftui', 'android-compose',
]);

export function normalizeStackPreferences(raw?: StackPreferences | null): StackPreferences | null {
  if (!raw || typeof raw !== 'object') return null;
  const pick = <T extends string>(val: unknown, set: Set<string>): T | undefined =>
    typeof val === 'string' && set.has(val) ? (val as T) : undefined;
  const fe = pick<FrontendFrameworkId>(raw.frontendFramework, VALID_SETS.fe);
  const be = pick<BackendFrameworkId>(raw.backendFramework, VALID_SETS.be);
  const db = pick<DatabaseChoiceId>(raw.database, VALID_SETS.db);
  const ui = pick<UiLibraryId>(raw.uiLibrary, VALID_SETS.ui);
  const css = pick<CssLibraryId>(raw.cssLibrary, VALID_SETS.css);
  if ((!fe || fe === 'auto') && (!be || be === 'auto') && (!db || db === 'auto') && (!ui || ui === 'auto') && (!css || css === 'auto')) {
    return null;
  }
  return {
    frontendFramework: fe ?? 'auto',
    backendFramework: be ?? 'auto',
    database: db ?? 'auto',
    uiLibrary: ui ?? 'auto',
    ...(css && css !== 'auto' ? { cssLibrary: css } : {}),
  };
}

const NON_CUSTODIAL_WALLET_RE = /非托管|自托管|助记词|端侧私钥|本地私钥|硬件钱包|冷钱包|mnemonic|seed\s*phrase|non[- ]?custodial|self[- ]?custod|bip-?39|bip-?44|secp256k1|ed25519/i;
const AI_RAG_DATA_RE = /\brag\b|向量检索|知识库问答|大模型应用|数据清洗|数据管道|机器学习|ai\s*agent|langchain|embedding|pgvector|data\s*pipeline/i;
const HEAVY_MEDIA_DESKTOP_RE = /音视频剪辑|视频剪辑|音频工作站|ffmpeg|录屏|非线性编辑|video\s*editor|audio\s*editor|\bdaw\b/i;
const TOB_ADMIN_RE = /中后台|后台管理|管理后台|\berp\b|\bcrm\b|\boas?\b|审批系统|复杂表格|工单系统|运营后台|admin\s*dashboard|back[- ]?office/i;
const STRONG_SEO_RE = /\bseo\b|搜索引擎优化/i;
const OUT_OF_WHITELIST_RE = /\b(unity3d|unity\s*engine|unreal\s*engine|ue5|godot|qt\s*c\+\+|pyqt|kernel\s*driver|linux\s*kernel\s*module|rtos|fpga|verilog|vhdl|cuda\s*kernel|blockchain\s*consensus\s*node)\b|内核驱动|嵌入式\s*rtos|游戏引擎\s*(?:unity|unreal)/gi;

export function extractRequirementProfile(params: {
  requirement: string;
  targetType: TargetType;
  preferences?: StackPreferences | null;
}): RequirementProfile {
  const { requirement, targetType, preferences } = params;
  const lower = requirement.toLowerCase();
  const isNonCustodial = NON_CUSTODIAL_WALLET_RE.test(lower);
  const isFinancial = /交易平台|交易所|撮合|支付|清算|结算|账本|钱包|金融|银行|基金|理财|风控|trading|exchange|ledger|payment|wallet|fintech|settlement|billing/i.test(lower);
  const isPrivacy = /医疗|病历|患者|政务|隐私|合规|加密|审计|多角色|权限|\brbac\b|hipaa|gdpr|medical|compliance/i.test(lower);
  const isHighConc = /高并发|大流量|秒杀|网关|多租户|分布式|实时推送|high[\s-]?concurrency|multi[\s-]?tenant|gateway|distributed/i.test(lower);
  const isMedia = HEAVY_MEDIA_DESKTOP_RE.test(lower) || /大屏|设计工具|画布|3d\s*建模|canvas\s*editor|webgl/i.test(lower);
  const isAiData = AI_RAG_DATA_RE.test(lower);
  const isOffline = /离线|弱网|local[\s-]?first|offline[\s-]?first|断网可用/i.test(lower);
  const isHardware = isNonCustodial || /蓝牙|ble\b|usb\b|nfc\b|tee\b|keychain|keystore|secure\s*enclave|生物识别|face\s*id|指纹/i.test(lower);
  const carrier = targetType === 'web'
    ? (STRONG_SEO_RE.test(lower) ? 'web-seo-ssr' : 'web-spa')
    : targetType === 'desktop' ? 'desktop'
      : targetType === 'api' ? 'api-service'
        : (/小程序|\btaro\b|uni-?app|mini[\s-]?program/i.test(lower) ? 'miniprogram' : 'mobile-app');
  const existingConstraints: string[] = [];
  if (preferences?.frontendFramework && preferences.frontendFramework !== 'auto') existingConstraints.push(`fe:${preferences.frontendFramework}`);
  if (preferences?.backendFramework && preferences.backendFramework !== 'auto') existingConstraints.push(`be:${preferences.backendFramework}`);
  if (preferences?.database && preferences.database !== 'auto') existingConstraints.push(`db:${preferences.database}`);
  if (preferences?.uiLibrary && preferences.uiLibrary !== 'auto') existingConstraints.push(`ui:${preferences.uiLibrary}`);
  if (/复用现有|既有代码库|存量项目|brownfield|existing\s*repo/i.test(lower)) existingConstraints.push('existing-repo');

  return {
    carrier,
    workload: isHighConc ? 'high-concurrency' : isAiData ? 'ai-data' : isMedia ? 'media-graphics' : 'crud',
    securityLevel: isNonCustodial ? 'non-custodial-keys' : isFinancial ? 'centralized-finance' : isPrivacy ? 'business-saas' : 'standard',
    dataShape: /向量检索|pgvector|embedding|\brag\b/i.test(lower) ? 'vector-ai'
      : /全文检索|elasticsearch|opensearch|full[- ]?text/i.test(lower) ? 'fulltext-search'
      : isOffline ? 'offline-local'
      : /非结构化|文档存储|json\s*文档|mongodb/i.test(lower) ? 'document-json'
      : 'relational',
    hardwareCapability: isHardware ? 'native-hardware-tee' : isOffline ? 'local-first' : 'online-only',
    existingConstraints,
  };
}

export function resolveFrameworkPlan(params: {
  requirement: string;
  targetType: TargetType;
  preferences?: StackPreferences | null;
}): ResolvedFrameworkPlan {
  const { requirement, targetType, preferences } = params;
  const lower = requirement.toLowerCase();
  const requirementProfile = extractRequirementProfile(params);

  const isStaticIntent = BACKEND_FRAMEWORKS.find((b) => b.id === 'static-mock')?.keywords?.test(lower) ?? false;
  const isMatchingOrUltraLowLatency = /撮合引擎|超低延迟|微秒|高频撮合|matching\s*engine|ultra[\s-]?low[\s-]?latency/i.test(lower);
  const isFinancialOrTrading = /交易平台|交易所|撮合|支付|清算|结算|账本|钱包|金融|银行|基金|理财|风控|trading|exchange|ledger|payment|wallet|fintech|settlement|billing/i.test(lower);
  const isNonCustodialWallet = NON_CUSTODIAL_WALLET_RE.test(lower);
  const isAiRagData = AI_RAG_DATA_RE.test(lower);
  const isHeavyMediaDesktop = HEAVY_MEDIA_DESKTOP_RE.test(lower);
  const isTobAdmin = TOB_ADMIN_RE.test(lower);
  const isHighConcurrency = /高并发|大流量|秒杀|网关|多租户|分布式|实时推送|high[\s-]?concurrency|multi[\s-]?tenant|gateway|distributed/i.test(lower);
  const isPrivacySensitive = /医疗|病历|患者|政务|隐私|合规|加密|审计|多角色|权限|\brbac\b|hipaa|gdpr|medical|compliance/i.test(lower);
  const isDocsOrBlog = /文档站|技术博客|个人博客|知识库站点|docs\s*site|static\s*blog/i.test(lower) || STRONG_SEO_RE.test(lower);
  const preferGoCore = targetType === 'api' || /交易平台|交易所|撮合|高并发|清算|网关|trading|exchange|high[\s-]?concurrency|gateway/i.test(lower);

  const feExplicit = preferences?.frontendFramework && preferences.frontendFramework !== 'auto' ? preferences.frontendFramework : null;
  const feId: Exclude<FrontendFrameworkId, 'auto'> = feExplicit ?? (
    targetType === 'api' ? 'none'
      : targetType === 'desktop'
        ? ((/\belectron\b/i.test(lower) || isHeavyMediaDesktop) ? 'electron-desktop' : 'tauri-desktop')
        : targetType === 'mobile'
          ? (/uni-?app|uniapp/i.test(lower) ? 'uniapp-miniprogram'
            : /小程序|\btaro\b|\bwxml\b|\bwxss\b|mini[\s-]?program/i.test(lower) ? 'taro-miniprogram'
            : /\bcapacitor\b|\bcordova\b|混合开发|hybrid\s*app|jsbridge/i.test(lower) ? 'capacitor-hybrid'
            : /\bflutter\b|\bdart\b/i.test(lower) ? 'flutter-mobile'
            : /原生\s*ios|\bswiftui\b|\buikit\b|ios\s*原生|iphone\s*原生/i.test(lower) ? 'ios-swiftui'
            : /原生\s*android|安卓原生|jetpack\s*compose|android\s*原生|\bkotlin\s+app\b/i.test(lower) ? 'android-compose'
            : (isNonCustodialWallet || isFinancialOrTrading) ? 'flutter-mobile'
            : 'expo-rn')
          : (FRONTEND_FRAMEWORKS.find((f) => !MOBILE_OR_NONE_FE.has(f.id) && f.keywords?.test(lower))?.id
            ?? (isDocsOrBlog ? 'astro-islands' : 'vanilla-esm'))
  );

  const beExplicit = preferences?.backendFramework && preferences.backendFramework !== 'auto' ? preferences.backendFramework : null;
  const beKeywordMatch = BACKEND_FRAMEWORKS.find((b) => b.keywords?.test(lower))?.id ?? null;
  const beId: Exclude<BackendFrameworkId, 'auto'> = beExplicit ?? beKeywordMatch ?? (
    isMatchingOrUltraLowLatency ? 'rust-axum'
      : (isFinancialOrTrading || isHighConcurrency)
        ? (preferGoCore ? 'go-gin' : 'hono-ts')
        : isAiRagData && !isStaticIntent ? 'python-fastapi'
          : isPrivacySensitive ? 'hono-ts'
            : 'node-native'
  );

  const dbExplicit = preferences?.database && preferences.database !== 'auto' ? preferences.database : null;
  const dbId: Exclude<DatabaseChoiceId, 'auto'> = dbExplicit ?? (
    beId === 'static-mock' ? 'none-mock'
      : /\bmysql\b|mariadb/i.test(lower) ? 'mysql'
        : /postgres|postgresql|\bpg\b|supabase|pgvector|向量检索/i.test(lower) ? 'postgresql'
          : (isFinancialOrTrading || isHighConcurrency || isAiRagData) && !isStaticIntent ? 'postgresql'
            : 'sqlite'
  );

  const uiExplicit = preferences?.uiLibrary && preferences.uiLibrary !== 'auto' ? preferences.uiLibrary : null;
  const uiId: Exclude<UiLibraryId, 'auto'> = uiExplicit ?? (
    MOBILE_OR_NONE_FE.has(feId) ? 'none'
      : UI_LIBRARIES.find((u) => u.keywords?.test(lower))?.id
        ?? (feId === 'vue3-vite' ? (isTobAdmin ? 'naive-ui' : 'shadcn-vue')
          : feId === 'react-vite' || feId === 'nextjs-app' ? (isTobAdmin ? 'ant-design' : 'shadcn-ui')
          : /官网|品牌|展示|landing|showcase|crypto|web3|ai\s*产品/i.test(lower) ? 'magic-aceternity'
          : 'forgeflow-ui')
  );

  const cssExplicit = preferences?.cssLibrary && preferences.cssLibrary !== 'auto' ? preferences.cssLibrary : null;
  const cssId: Exclude<CssLibraryId, 'auto'> = cssExplicit ?? (
    CSS_LIBRARIES.find((c) => c.keywords?.test(lower))?.id
      ?? (uiId === 'daisyui' ? 'daisyui-tailwind'
        : ['react-vite', 'nextjs-app', 'vue3-vite', 'astro-islands', 'svelte-kit'].includes(feId) ? 'tailwindcss'
        : /文档站|技术博客|极客工具|markdown\s*阅读/i.test(lower) ? 'pico-classless'
        : 'open-props-tokens')
  );

  const frontend = FRONTEND_FRAMEWORKS.find((f) => f.id === feId) ?? FRONTEND_FRAMEWORKS[0]!;
  const backend = BACKEND_FRAMEWORKS.find((b) => b.id === beId) ?? BACKEND_FRAMEWORKS[1]!;
  const database = DATABASE_CHOICES.find((d) => d.id === dbId) ?? DATABASE_CHOICES[1]!;
  const uiLibrary = UI_LIBRARIES.find((u) => u.id === uiId) ?? UI_LIBRARIES[0]!;
  const cssLibrary = CSS_LIBRARIES.find((c) => c.id === cssId) ?? CSS_LIBRARIES[0]!;

  const archId: ArchitecturePatternId =
    beId === 'static-mock' ? 'zero-surface-static-edge'
      : isFinancialOrTrading ? 'financial-zero-trust-ledger'
        : isHighConcurrency ? 'high-concurrency-edge-cqrs'
          : isPrivacySensitive ? 'privacy-hardened-rbac'
            : 'hardened-modular-monolith';
  const architecture = ARCH_MAP.get(archId)!;

  const usesBuiltinUiKit = feId !== 'none' && feId !== 'expo-rn' && uiLibrary.usesBuiltinUiKit;
  const isStaticMockOnly = backend.id === 'static-mock';
  const inferred = { frontend: !feExplicit, backend: !beExplicit, database: !dbExplicit, uiLibrary: !uiExplicit, cssLibrary: !cssExplicit };

  const mobileSecurity: MobileSecurityBlueprint | null = targetType === 'mobile'
    ? (isNonCustodialWallet
      ? {
        tier: 'non-custodial-rust-core',
        labelZh: '非托管私钥级（UI + 原生安全底座 + Rust 密码学核心）',
        labelEn: 'Non-Custodial Rust Core (UI + Native Security + Rust FFI)',
        needsRustCore: true,
        summaryZh: '端侧持有私钥/助记词：强制引入无 GC 可确定性内存零化的 Rust 密码学核心（BIP44/Secp256k1/Ed25519 经 FFI 直连双端），Keychain/Keystore 与反调试由原生层负责。',
        summaryEn: 'Device holds private keys/mnemonics: use Rust crypto core via FFI for deterministic zeroization + native Keychain/Keystore & anti-debugging.',
      }
      : isFinancialOrTrading
        ? {
          tier: 'centralized-finance',
          labelZh: '中心化金融级（Flutter/原生 + 原生安全壳，无需硬上 Rust）',
          labelEn: 'Centralized Finance (Flutter/Native + Native Security Shell)',
          needsRustCore: false,
          summaryZh: '账本与风控全在后端：重点做好防调试/SSL Pinning/防截屏/硬件绑定等原生安全壳，无需低 ROI 硬上端侧 Rust。',
          summaryEn: 'Server holds ledger & risk controls: enforce SSL pinning, anti-debug & hardware binding without unnecessary client-side Rust.',
        }
        : {
          tier: 'standard',
          labelZh: '常规业务移动端',
          labelEn: 'Standard Mobile',
          needsRustCore: false,
          summaryZh: '标准跨端架构，按需启用安全存储与离线容错。',
          summaryEn: 'Standard cross-platform mobile architecture with secure storage and offline resilience.',
        })
    : null;

  const outOfWhitelistTopics = [...new Set([...requirement.matchAll(OUT_OF_WHITELIST_RE)].map((m) => m[0].trim()).filter(Boolean))];

  const advisories: StackAdvisory[] = [];
  if (outOfWhitelistTopics.length > 0) {
    advisories.push({
      code: 'OUT_OF_WHITELIST_STACK',
      severity: 'warning',
      title: `检测到超出白名单底座的专用领域栈 (${outOfWhitelistTopics.join(', ')})`,
      detail: '为防止 AI 擅自拼装未经验证的冷门依赖链导致编译失控，请人工确认目标技术方案或改用受控白名单底座。',
    });
  }
  if (frontend.id === 'electron-desktop' && !isHeavyMediaDesktop) {
    advisories.push({
      code: 'ELECTRON_HEAVY_FOOTPRINT',
      severity: 'warning',
      title: 'Electron 内存占用与攻击面较大',
      detail: '如无重度 Node 原生插件依赖，建议优先采用 Tauri v2 (Rust) 以获得 S 级安全隔离与极小安装包。',
      recommendedPatch: { frontendFramework: 'tauri-desktop' },
      recommendedLabel: '升级为 Tauri v2 (Rust)',
    });
  }
  if (frontend.id === 'capacitor-hybrid' && (isFinancialOrTrading || isPrivacySensitive)) {
    advisories.push({
      code: 'HYBRID_WEBVIEW_FINANCE_RISK',
      severity: 'warning',
      title: '金融/高敏场景不建议使用 WebView 混合壳',
      detail: 'JSBridge 暴露面大且易受调试/Hook 影响，高频交互流畅度也不及自绘/原生方案，建议升级至 Flutter 或双端原生。',
      recommendedPatch: { frontendFramework: 'flutter-mobile' },
      recommendedLabel: '升级为 Flutter',
    });
  }
  if (backend.id === 'express-ts') {
    advisories.push({
      code: 'EXPRESS_WEAK_DEFAULTS',
      severity: 'warning',
      title: 'Express 缺少原生强 Schema 校验与现代性能优势',
      detail: '新项目建议优先选择 Hono + Zod（TS 强类型校验、轻依赖）或 Go/Rust，以降低输入校验遗漏与依赖面。',
      recommendedPatch: { backendFramework: isFinancialOrTrading || isHighConcurrency ? 'go-gin' : 'hono-ts' },
      recommendedLabel: isFinancialOrTrading || isHighConcurrency ? '升级为 Go (Gin)' : '升级为 Hono + Zod',
    });
  }
  if (database.id === 'sqlite' && (isFinancialOrTrading || isHighConcurrency)) {
    advisories.push({
      code: 'SQLITE_HIGH_CONCURRENCY_LIMIT',
      severity: 'warning',
      title: '金融/高并发场景不建议以 SQLite 作为生产主库',
      detail: 'SQLite 单写者锁模型无法承载多节点并发写入与分布式账本扩容，建议升级为 PostgreSQL（单机沙箱可降级演练）。',
      recommendedPatch: { database: 'postgresql' },
      recommendedLabel: '升级为 PostgreSQL',
    });
  }
  if (backend.id === 'static-mock' && isFinancialOrTrading) {
    advisories.push({
      code: 'STATIC_MOCK_FINANCE_LIMIT',
      severity: 'warning',
      title: '纯前端 Mock 不可用于真实资金/交易结算',
      detail: '真实交易与账本强依赖服务端复式记账、幂等防重放与数据库事务；若仅作交互演示可忽略。',
      recommendedPatch: { backendFramework: 'go-gin', database: 'postgresql' },
      recommendedLabel: '升级为 Go + PostgreSQL',
    });
  }

  const clampScore = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
  const penalty = advisories.filter((a) => a.severity === 'warning').length * 3;
  const securityScore = clampScore(
    TIER_SCORE[frontend.securityTier] * 0.25
    + TIER_SCORE[backend.securityTier] * 0.30
    + TIER_SCORE[database.securityTier] * 0.25
    + TIER_SCORE[architecture.securityTier] * 0.12
    + TIER_SCORE[uiLibrary.securityTier] * 0.04
    + TIER_SCORE[cssLibrary.securityTier] * 0.04
    - penalty
  );
  const performanceScore = clampScore(
    TIER_SCORE[frontend.performanceTier] * 0.25
    + TIER_SCORE[backend.performanceTier] * 0.30
    + TIER_SCORE[database.performanceTier] * 0.25
    + TIER_SCORE[architecture.performanceTier] * 0.12
    + TIER_SCORE[uiLibrary.performanceTier] * 0.04
    + TIER_SCORE[cssLibrary.performanceTier] * 0.04
    - Math.floor(penalty * 0.67)
  );

  const selectionRationale =
    isNonCustodialWallet && targetType === 'mobile' ? '识别到非托管钱包/端侧私钥信号，升级为 Flutter/原生 UI + 原生安全底座 + Rust FFI 密码学零化核心'
      : isMatchingOrUltraLowLatency ? '识别到撮合/超低延迟信号，自动优先零 GC 内存安全 Rust (Axum) + PostgreSQL + 金融双录账本架构'
        : isFinancialOrTrading && !isStaticMockOnly ? '识别到金融/交易/支付信号，自动优先强类型并发后端 + PostgreSQL + 金融双录账本架构'
          : isHighConcurrency && !isStaticMockOnly ? '识别到高并发/网关/多租户信号，自动优先 Go/Hono + PostgreSQL + CQRS 读写分离架构'
            : isAiRagData && !isStaticMockOnly ? '识别到 AI / RAG / 数据管道信号，自动优先 FastAPI + Pydantic v2 + PostgreSQL（pgvector 友好）'
              : isPrivacySensitive && !isStaticMockOnly ? '识别到隐私/医疗/RBAC 信号，自动优先强校验边界与隐私纵深防御架构'
                : beId === 'static-mock' ? '识别到纯前端展示意图，采用零服务端攻击面静态边缘架构'
                  : targetType === 'desktop' && isHeavyMediaDesktop ? '识别到重音视频剪辑/FFmpeg 需求，自动选用 Electron 保障渲染一致性与原生 Node 生态'
                    : targetType === 'desktop' && !/\belectron\b/i.test(lower) ? '桌面端安全与性能优先，默认选用 Tauri v2 (Rust) 替代 Electron'
                      : isDocsOrBlog ? '文档/博客/强 SEO 站点默认选用 Astro Islands 零客户端 JS 架构'
                        : '常规业务默认选用零依赖稳态架构（最小供应链攻击面 + 秒级启动）';

  const terminalFormFactor = inferTerminalFormFactor({ requirement, targetType, frontendFramework: frontend.id });
  const terminalProfile = getTerminalProfileSpec(terminalFormFactor);
  const hardwareCrypto = resolveHardwareCryptoPolicy({
    requirement,
    targetType,
    architectureId: archId,
    terminalFormFactor,
    isStaticMockOnly,
  });
  const tag = (inf: boolean) => (inf ? 'auto-matched' : 'user-selected');
  const sandboxNote = frontend.id === 'vanilla-esm' && (backend.id === 'node-native' || backend.id === 'static-mock')
    ? 'Zero-dependency runtime aligns natively with the pre-scaffolded sandbox scripts (`typecheck`, `test`, `build`, `e2e`, `healthcheck`).'
    : 'Align architecture & module layout to the selected stack while keeping `package.json` verification scripts (`typecheck`, `test`, `build`, `e2e`, `healthcheck`) executable and green inside the workspace sandbox.';

  const hwPromptLine = hardwareCrypto.tier !== 'standard'
    ? [`- Hardware Cryptography Tier: ${hardwareCrypto.tier} (${hardwareCrypto.capabilities.join(', ')}) — ${hardwareCrypto.rationaleEn}`]
    : [];
  const hwCharterLine = hardwareCrypto.tier !== 'standard'
    ? [`- **Hardware Cryptography**: **${hardwareCrypto.labelZh}** (\`${hardwareCrypto.tier}\` · ${hardwareCrypto.capabilities.join(', ')}) — ${hardwareCrypto.rationaleZh}`]
    : [];

  const profileLine = `- 6D Requirement Profile: carrier=${requirementProfile.carrier}, workload=${requirementProfile.workload}, sec=${requirementProfile.securityLevel}, data=${requirementProfile.dataShape}, hw=${requirementProfile.hardwareCapability}`;
  const mobileSecPromptLine = mobileSecurity && mobileSecurity.tier !== 'standard'
    ? [`- Mobile Security Tier: ${mobileSecurity.tier} (needsRustCore=${mobileSecurity.needsRustCore}) — ${mobileSecurity.summaryEn}`]
    : [];
  const mobileSecCharterLine = mobileSecurity && mobileSecurity.tier !== 'standard'
    ? [`- **Mobile Security Layer**: **${mobileSecurity.labelZh}** (\`${mobileSecurity.tier}\`) — ${mobileSecurity.summaryZh}`]
    : [];

  const promptBlock = [
    `Dynamic Framework, Terminal Form-Factor, CSS/UI Library & Modular Architecture Plan:`,
    profileLine,
    `- Architecture Pattern: ${architecture.name} [Security ${architecture.securityTier} / Performance ${architecture.performanceTier}]`,
    `- Architecture Invariants: ${architecture.coreInvariants}`,
    `- Security & Performance Score: Security ${securityScore}/100 · Performance ${performanceScore}/100`,
    `- Selection Rationale: ${selectionRationale}`,
    ...mobileSecPromptLine,
    ...hwPromptLine,
    `- Target Terminal: ${terminalProfile.label} (${terminalProfile.shortBadge})`,
    `- Frontend: ${frontend.name} (${tag(inferred.frontend)}, Sec ${frontend.securityTier}/Perf ${frontend.performanceTier})`,
    `- CSS Styling Library: ${cssLibrary.name} [${cssLibrary.githubRepo}] (${tag(inferred.cssLibrary)})`,
    `- CSS Library Guideline: ${cssLibrary.stylingGuideline}`,
    `- UI Component & Icon Library: ${uiLibrary.name} (${tag(inferred.uiLibrary)})`,
    `- UI Library Guideline: ${uiLibrary.componentGuideline}`,
    `- Backend: ${backend.name} (${tag(inferred.backend)}, Sec ${backend.securityTier}/Perf ${backend.performanceTier})`,
    `- Database: ${database.name} (${tag(inferred.database)}, Sec ${database.securityTier}/Perf ${database.performanceTier})`,
    ...(advisories.length ? [`- Active Risk Advisories: ${advisories.map((a) => `[${a.code}] ${a.title}`).join('; ')}`] : []),
    `- Frontend Modular Split: ${frontend.moduleLayout}`,
    `- Frontend Abstraction Rule: ${frontend.abstractionRule}`,
    `- Backend Modular Split: ${backend.moduleLayout}`,
    `- Backend Abstraction Rule: ${backend.abstractionRule}`,
    `- DB & Table Standards: snake_case tables/columns, mandatory id/created_at/updated_at (+ version/deleted_at where needed), integer cents or DECIMAL (NEVER FLOAT/DOUBLE) for money, UTC timestamps, composite indexes + cursor/keyset pagination (zero N+1 / zero SELECT *), forward-compatible migrations inside ACID transactions.`,
    `- Maintainability & Robustness Invariants: Strictly separate Domain -> Service/State -> Adapter -> UI Components (<=300 lines/file, <=60 lines/fn, zero circular dependencies, explicit error boundaries). ${sandboxNote}`,
  ].join('\n');

  const charterBlock = [
    `### Selected Stack Blueprint (Security & Performance First Contract)`,
    `- **Architecture Pattern**: ${architecture.name} (Sec ${architecture.securityTier} / Perf ${architecture.performanceTier}) — ${architecture.coreInvariants}`,
    `- **Security / Performance Rating**: Security **${securityScore}/100** · Performance **${performanceScore}/100** (${selectionRationale})`,
    ...mobileSecCharterLine,
    ...hwCharterLine,
    `- **Target Terminal**: ${terminalProfile.label}`,
    `- **Frontend**: ${frontend.name} (Sec ${frontend.securityTier}/Perf ${frontend.performanceTier}) — ${frontend.moduleLayout}`,
    `- **CSS Styling Library**: ${cssLibrary.name} — ${cssLibrary.stylingGuideline}`,
    `- **UI Library & Icons**: ${uiLibrary.name} — ${uiLibrary.componentGuideline}`,
    `- **Frontend Abstraction**: ${frontend.abstractionRule}`,
    `- **Backend**: ${backend.name} (Sec ${backend.securityTier}/Perf ${backend.performanceTier}) — ${backend.moduleLayout}`,
    `- **Backend Abstraction**: ${backend.abstractionRule}`,
    `- **Storage**: ${database.name} (Sec ${database.securityTier}/Perf ${database.performanceTier})`,
    ...(advisories.length ? [`- **Risk Advisories**: ${advisories.map((a) => `[${a.code}] ${a.title} — ${a.detail}`).join(' | ')}`] : []),
  ].join('\n');

  return {
    frontend, backend, database, uiLibrary, cssLibrary, architecture, hardwareCrypto,
    requirementProfile, mobileSecurity, outOfWhitelistTopics,
    terminalFormFactor, terminalProfile, usesBuiltinUiKit, isStaticMockOnly,
    securityScore, performanceScore, selectionRationale, advisories,
    inferred, promptBlock, charterBlock,
  };
}
