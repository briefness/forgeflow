/**
 * Isomorphic Dynamic Framework & Modular Architecture Catalog (`src/core/profiles/framework-catalog.ts`).
 * Browser- and Node-safe (zero `node:*` imports) shared by Vue Web UI and S1–S4 orchestrator.
 */
import type { TargetType } from '../types.js';
import { getTerminalProfileSpec, inferTerminalFormFactor, type TerminalFormFactor, type TerminalProfileSpec } from './terminal-standards.js';

export type FrontendFrameworkId =
  | 'auto' | 'vanilla-esm' | 'vue3-vite' | 'react-vite' | 'nextjs-app' | 'astro-islands' | 'svelte-kit'
  | 'expo-rn' | 'capacitor-hybrid' | 'taro-miniprogram' | 'uniapp-miniprogram' | 'flutter-mobile'
  | 'ios-swiftui' | 'android-compose' | 'electron-desktop' | 'tauri-desktop' | 'none';

export type BackendFrameworkId =
  | 'auto' | 'static-mock' | 'node-native' | 'hono-ts' | 'fastify-ts' | 'express-ts' | 'nestjs-ts' | 'python-fastapi' | 'go-gin';

export type DatabaseChoiceId = 'auto' | 'none-mock' | 'sqlite' | 'postgresql';

export type UiLibraryId =
  | 'auto' | 'forgeflow-ui' | 'shadcn-ui' | 'shadcn-vue' | 'magic-aceternity' | 'element-plus' | 'naive-ui' | 'ant-design' | 'daisyui' | 'none';

export type CssLibraryId =
  | 'auto' | 'tailwindcss' | 'unocss' | 'daisyui-tailwind' | 'open-props-tokens' | 'css-modules' | 'pico-classless';

export interface StackPreferences {
  frontendFramework?: FrontendFrameworkId;
  backendFramework?: BackendFrameworkId;
  database?: DatabaseChoiceId;
  uiLibrary?: UiLibraryId;
  cssLibrary?: CssLibraryId;
}

export interface FrameworkOptionMeta<TId extends string> {
  id: TId;
  name: string;
  shortName: string;
  tagline: string;
  bestFor: string;
  keywords: RegExp | null;
  moduleLayout: string;
  abstractionRule: string;
}

export interface UiLibraryOptionMeta {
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

export interface CssLibraryOptionMeta {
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

export interface ResolvedFrameworkPlan {
  frontend: FrameworkOptionMeta<Exclude<FrontendFrameworkId, 'auto'>>;
  backend: FrameworkOptionMeta<Exclude<BackendFrameworkId, 'auto'>>;
  database: (typeof DATABASE_CHOICES)[number];
  uiLibrary: UiLibraryOptionMeta;
  cssLibrary: CssLibraryOptionMeta;
  terminalFormFactor: TerminalFormFactor;
  terminalProfile: TerminalProfileSpec;
  usesBuiltinUiKit: boolean;
  isStaticMockOnly: boolean;
  inferred: { frontend: boolean; backend: boolean; database: boolean; uiLibrary: boolean; cssLibrary: boolean };
  promptBlock: string;
  charterBlock: string;
}

const mkFw = <T extends string>(
  rows: readonly (readonly [T, string, string, string, string, RegExp | null, string, string])[]
): readonly FrameworkOptionMeta<T>[] =>
  rows.map(([id, name, shortName, tagline, bestFor, keywords, moduleLayout, abstractionRule]) => ({
    id, name, shortName, tagline, bestFor, keywords, moduleLayout, abstractionRule,
  }));

export const FRONTEND_FRAMEWORKS = mkFw<Exclude<FrontendFrameworkId, 'auto'>>([
  ['vanilla-esm', '原生 ES Modules + CSS Tokens（零构建极速）', '原生 ESM', '零打包依赖、秒级启动、直接复用 ForgeFlow 120fps 动效与 WebGL 引擎', '品牌官网、交互展示页、高稳态轻量 Web 应用', /原生\s*js|vanilla|零依赖|无框架|纯\s*html/i,
    '`public/domain/*.js`（纯业务规则）、`public/adapters/*.js`（API/Mock/Storage）、`public/state/*.js`（状态机）、`public/ui/*.js`（视图组件 <=300 行）',
    '视图层严禁直接操作 `fetch`/`localStorage`；通过 `adapters/` 抽象数据端口，使用 XSS 安全的 DOM 工厂函数渲染'],
  ['vue3-vite', 'Vue 3 (<script setup>) + TypeScript + Vite + Tailwind', 'Vue 3', '响应式组合式 API、高内聚 Composables 与清晰组件边界', '中大型 Web 应用、管理工作台、交互式工具产品', /\bvue\b|vue\s*3|nuxt|pinia|element\s*plus|naive\s*ui/i,
    '`src/domain/`、`src/services/`、`src/composables/`、`src/components/`、`src/views/`',
    '全部组件采用 `<script setup lang="ts">`，业务逻辑下沉至 `composables/` 与 `domain/`，禁止在模板中写复杂计算或直接使用 `v-html`'],
  ['react-vite', 'React 19 + TypeScript + Vite + Tailwind', 'React + Vite', '声明式组件树、自定义 Hooks 抽象与庞大生态兼容', '现代 SaaS 应用、复杂交互前端与组件库驱动产品', /\breact\b|shadcn|radix|zustand|tanstack/i,
    '`src/domain/`、`src/adapters/`、`src/hooks/`、`src/components/`、`src/features/`',
    '按 Feature 垂直拆分模块，严格分离容器/状态 Hook 与纯展示组件，禁止 `dangerouslySetInnerHTML` 与巨型单文件组件'],
  ['nextjs-app', 'Next.js App Router + TypeScript + Tailwind', 'Next.js', '全栈 SSR/RSC 首屏极速与 SEO 友好架构', '内容营销官网、SEO 敏感产品、一体化全栈 Web 平台', /\bnext\.?js\b|app\s*router|\brsc\b|server\s*components|\bssr\b/i,
    '`app/`、`src/domain/`、`src/server/`、`src/components/`、`src/lib/`',
    '默认 Server Components，仅将交互叶子节点标记 `"use client"`；所有输入边界在服务端做 Schema 校验'],
  ['astro-islands', 'Astro Islands + TypeScript + Tailwind', 'Astro', '默认零 JS 极致首屏性能 + 按需水合交互孤岛', '品牌官网、文档站、博客、营销落地页', /\bastro\b|静态博客|文档站|islands\s*architecture/i,
    '`src/layouts/`、`src/sections/`、`src/islands/`、`src/data/`、`src/styles/`',
    '静态内容零客户端 JS，交互模块通过独立 Island 组件隔离，保持极小 Bundle 与满分 Core Web Vitals'],
  ['svelte-kit', 'Svelte 5 (Runes) + SvelteKit + TypeScript', 'SvelteKit', '编译期细粒度响应、极小运行时与丝滑内置过渡', '高帧率交互应用、轻量全栈工具与创意展示站', /\bsvelte\b|sveltekit/i,
    '`src/lib/domain/`、`src/lib/stores/`、`src/lib/components/`、`src/routes/`',
    '使用 `$state`/`$derived` 显式管理状态，领域计算与 UI 组件解耦'],
  ['expo-rn', 'Expo (React Native) + TypeScript', 'Expo RN', 'iOS / Android 跨端原生体验与统一导航手势', '移动端 App（iOS / Android）', /\bexpo\b|react\s*native|移动端|\bios\b|\bandroid\b|手机\s*app/i,
    '`app/src/domain/`、`app/src/api-client.ts`、`app/src/state.ts`、`app/src/components/`、`app/src/screens/`',
    '统一 44pt 触控热区与 SafeArea 适配，长列表虚拟化，网络请求与离线状态通过独立适配器隔离，敏感凭据走 SecureStore'],
  ['capacitor-hybrid', 'Capacitor Hybrid (WebView 混合开发 App)', 'Capacitor Hybrid', 'Web 应用原生容器化、受控 JSBridge 白名单与双端安全区适配', 'H5 转原生、内容/活动混合开发 App', /\bcapacitor\b|\bcordova\b|hybrid\s*混合|混合开发\s*app|jsbridge/i,
    '`capacitor.config.ts`、`src/bridge/native-bridge.ts`、`src/domain/`、`src/ui/`',
    '严禁 `allowNavigation: ["*"]` 与无 origin 校验的 `postMessage`；配置 `viewport-fit=cover` + `env(safe-area-inset-*)` 与离线兜底页'],
  ['electron-desktop', 'Electron + TypeScript 桌面客户端', 'Electron 桌面', '跨 macOS / Windows 桌面体验、强隔离沙箱进程模型与受控 IPC 桥接', '重交互桌面工作台、音视频与本地文件工具', /\belectron\b|electron\s*桌面/i,
    '`electron/main.ts`、`electron/preload.ts`、`src/domain/`、`src/renderer/`',
    '强制 `nodeIntegration: false` / `contextIsolation: true` / `sandbox: true`，`contextBridge` 仅暴露白名单方法，外链限制 `https:`/`mailto:`'],
  ['tauri-desktop', 'Tauri v2 (Rust + Web) 轻量桌面客户端', 'Tauri 桌面', '极小安装包、Rust 原生能力与 Capabilities 最小权限安全模型', '高性能轻量桌面工具、开发者客户端', /\btauri\b|桌面客户端|桌面端应用|mac\s*桌面应用|windows\s*桌面客户端/i,
    '`src-tauri/tauri.conf.json`、`src-tauri/capabilities/`、`src-tauri/src/`、`src/`',
    '强制非空 CSP 与最小权限 `capabilities/*.json`（禁止通配 Shell/全盘 FS 权限），退出时优雅关闭本地存储'],
  ['taro-miniprogram', 'Taro 4 (React/TS) 小程序（微信 / 支付宝 / 抖音）', 'Taro 小程序', '主包 <=2MB 分包治理、胶囊按钮避让、差量 setData 与多端小程序编译', '微信小程序、支付宝小程序、抖音小程序与多端轻应用', /微信小程序|支付宝小程序|抖音小程序|小程序|\btaro\b|\bwxml\b|\bwxss\b|mini[\s-]?program/i,
    '`src/app.config.ts`（主包 + `subPackages` + `tabBar`）、`src/domain/`、`src/adapters/wx-request.ts`、`src/pages/`、`src/subpackages/`、`src/components/`',
    '严禁依赖浏览器 DOM/Window API；主包 <=2MB 强制分包与按需注入；顶部导航动态避让微信右上角胶囊；`setData` 仅传最小差量路径'],
  ['uniapp-miniprogram', 'UniApp (Vue 3 + TS) 多端小程序与 H5', 'UniApp 小程序', 'Vue 3 `<script setup>` 语法一套代码编译微信小程序 / H5 / App', 'Vue 生态微信小程序、多端营销与交易小程序', /uni-?app|uniapp/i,
    '`src/pages.json`（路由与 `subPackages`）、`src/domain/`、`src/services/request.ts`、`src/stores/`、`src/pages/`、`src/components/`',
    '全量使用 `uni.*` 跨端 API 适配器，严禁直调浏览器 `window`/`document`；主包 <=2MB 分包并适配状态栏/胶囊/底部安全区'],
  ['flutter-mobile', 'Flutter (Dart) 跨端原生高性能 App', 'Flutter', 'Impeller/Skia 自绘 120fps 一致体验、Clean Architecture 与强类型状态管理', '高性能视觉一致 iOS / Android 跨端 App', /\bflutter\b|\bdart\b/i,
    '`lib/domain/`、`lib/data/`、`lib/presentation/`',
    '长列表强制 `ListView.builder` 懒加载，优先 `const` Widget 减少重建，敏感存储走 `flutter_secure_storage`'],
  ['ios-swiftui', '原生 iOS (SwiftUI + Swift Concurrency)', '原生 iOS', '严格遵循 Apple HIG、@MainActor 并发安全与 Keychain 硬件级加密', '原生 iPhone / iPad 高品质应用', /原生\s*ios|\bswiftui\b|\buikit\b|ios\s*原生|iphone\s*原生/i,
    '`Sources/Domain/`、`Sources/Data/`（URLSession + Keychain）、`Sources/Presentation/`（MVVM `@Observable` + SwiftUI Views）',
    'UI 更新严格 `@MainActor`，异步采用 `async/await` 结构化并发与 `[weak self]` 防循环引用，凭据只存 Keychain Services'],
  ['android-compose', '原生 Android (Kotlin + Jetpack Compose · Material 3)', '原生 Android', 'Material 3 设计语言、StateFlow 单向数据流与 Room + Keystore 安全存储', '原生 Android 手机与平板应用', /原生\s*android|安卓原生|jetpack\s*compose|android\s*原生|\bkotlin\s+app\b/i,
    '`app/src/main/java/.../domain/`、`data/`（Room + EncryptedSharedPreferences）、`ui/`（Compose + ViewModel StateFlow）',
    '遵循 UDF 单向数据流与 State Hoisting，`LazyColumn` 必配稳定 key，适配 Edge-to-Edge WindowInsets 与 R8 混淆'],
  ['none', '无前端界面（纯 API / 后台服务）', '纯后端', '专注接口契约、数据一致性与高并发吞吐', 'REST / RPC 微服务、任务调度、网关服务', /纯后端|无前端|headless|微服务|纯\s*api/i,
    '无需前端目录，专注服务端模块分层与 OpenAPI 契约',
    '通过清晰的 DTO/Schema 契约与错误码对外暴露能力'],
]);

export const BACKEND_FRAMEWORKS = mkFw<Exclude<BackendFrameworkId, 'auto'>>([
  ['static-mock', '纯前端 Mock 适配器（无需后端服务）', '纯前端 Mock', '客户端 Repository 抽象 + 本地持久化，零后端部署负担', '官网展示页、交互原型、纯静态工具页', /不要后端|无后端|无需后端|纯\s*web|纯页面|纯前端|数据可以\s*mock|mock\s*数据|static\s*only|no\s*backend/i,
    '`public/mocks/`、`public/adapters/mock-*-repository.js`、`public/state/`',
    '即使采用 Mock 数据也必须通过 Repository 接口封装，未来接入真实后端只需替换适配器而零改 UI'],
  ['node-native', 'Node.js 22 原生 HTTP + node:sqlite（零依赖稳态）', 'Node Native', '零三方框架漏洞、内置 SQLite WAL、最快冷启动与沙箱稳定性', '轻量全栈应用、本地优先工具、高可靠内部系统', /node\s*原生|零依赖后端|node:http|node:sqlite/i,
    '`src/domain/`、`src/repositories/`、`src/cache.mjs` & `src/resilience.mjs`、`src/routes/`、`src/server.mjs`',
    '路由层严禁写 SQL 与业务分支；所有存储、缓存、事件通过 Port 接口注入，支持单测独立运行'],
  ['hono-ts', 'Hono + TypeScript + Zod', 'Hono', '超轻量 Web Standard 路由、端到端类型推导与边缘兼容', '现代 TypeScript API、Cloudflare Workers / Node 通用后端', /\bhono\b|cloudflare\s*workers|edge\s*api/i,
    '`src/domain/`、`src/services/`、`src/repositories/`、`src/routes/*.ts`、`src/middleware/`',
    '使用 Zod 统一请求校验与错误格式化，子路由按业务聚合根拆分并注入 Service 实例'],
  ['fastify-ts', 'Fastify + TypeScript + JSON Schema', 'Fastify', '高性能插件化架构、原生 Schema 序列化加速与结构化日志', '高吞吐 Node.js API 与企业级后端服务', /\bfastify\b/i,
    '`src/plugins/`、`src/modules/<feature>/`、`src/shared/`',
    '采用 Fastify Plugin 封装边界，按业务域垂直分模块，所有接口声明显式输入/输出 Schema'],
  ['express-ts', 'Express + TypeScript', 'Express', '成熟稳定的中间件生态与极低团队上手成本', '传统 Node.js Web 服务与存量团队协作项目', /\bexpress\b/i,
    '`src/routes/`、`src/controllers/`、`src/services/`、`src/repositories/`、`src/middleware/`',
    '严格三层解耦（Controller 仅做参数与响应映射，Service 承载业务编排，Repository 负责数据持久化）'],
  ['nestjs-ts', 'NestJS (TypeScript Modular DI)', 'NestJS', '强约束依赖注入、模块化域隔离与企业级可维护性', '复杂多域企业后端、多人协作中台系统', /\bnest\.?js\b|nestjs/i,
    '`src/modules/<domain>/`（module/controller/service/repository/dto）、`src/common/`',
    '禁止跨模块直接访问他域数据库表，模块间仅通过导出 Service 接口通信'],
  ['python-fastapi', 'Python 3.12 + FastAPI + Pydantic v2', 'FastAPI', '自动 OpenAPI 文档、强类型数据校验与 AI/数据生态无缝衔接', 'AI 应用后端、数据服务、Python 团队主力后端', /\bfastapi\b|\bpython\b|pydantic|uvicorn|\bdjango\b|\bflask\b/i,
    '`app/domain/`、`app/schemas/`、`app/repositories/`、`app/services/`、`app/api/routes/`、`app/core/`',
    '利用 FastAPI `Depends` 注入仓储与服务，严格分离 ORM/SQL 模型与 Pydantic API Schema'],
  ['go-gin', 'Go 1.23 + Gin / net/http (Clean Layout)', 'Go (Gin)', '极低内存占用、原生高并发 Goroutine 与单二进制交付', '高并发网关、基础架构服务、低延迟核心 API', /\bgolang\b|\bgo\s+gin\b|\bgin\b|\bchi\b|\bfiber\b|go\s*后端/i,
    '`cmd/server/main.go`、`internal/domain/`、`internal/service/`、`internal/repository/`、`internal/handler/`、`internal/middleware/`',
    '依赖倒置：在 `domain/` 定义 Repository Interface，在 `repository/` 实现持久化，所有 I/O 传递 `context.Context`'],
]);

export const DATABASE_CHOICES: readonly { id: Exclude<DatabaseChoiceId, 'auto'>; name: string; shortName: string; tagline: string }[] = [
  { id: 'none-mock', name: '无数据库（客户端 Mock / localStorage）', shortName: '无 DB (Mock)', tagline: '纯前端演示与静态站，零持久化运维负担' },
  { id: 'sqlite', name: 'SQLite (WAL 模式 · 零运维嵌入式)', shortName: 'SQLite WAL', tagline: '单机高可靠 ACID 事务、零外部依赖立即可跑' },
  { id: 'postgresql', name: 'PostgreSQL（生产级关系数据库）', shortName: 'PostgreSQL', tagline: '多节点并发、复杂索引与 JSONB 扩展能力' },
];

export const UI_LIBRARIES: readonly UiLibraryOptionMeta[] = (
  [
    ['forgeflow-ui', '内置 ForgeFlow UI + Lucide 风格图标库（零依赖开箱即用）', '内置 UI Kit', '受 shadcn/ui、Radix、Lucide、Sonner 启发，离线沙箱 100% 同构可用', '原生 ESM / 快速高保真原型与免构建 Web 应用',
      ['vanilla-esm', 'astro-islands', 'vue3-vite', 'react-vite', 'nextjs-app', 'svelte-kit', 'capacitor-hybrid', 'electron-desktop', 'tauri-desktop'], /内置组件|forgeflow\s*ui|零依赖组件|ui-kit/i, true,
      '直接复用内置 `/ui-kit.css` + `/ui-kit.js`（`.ff-btn`/`.ff-card`/`.ff-badge`/`.ff-input`/`.ff-table`/`.ff-kpi`/`<i data-ff-icon="shield-check"></i>`/`ForgeFlowUI.toast`/`openOverlay`/`[data-ff-accordion]`），严禁用手写粗糙 SVG 或 Emoji 替代矢量图标'],
    ['shadcn-ui', 'shadcn/ui + Radix Primitives + Tailwind + Lucide', 'shadcn/ui', '开源可复制源码组件标准（v0/Lovable 同款），完全可控且 AI 友好', 'React / Next.js 现代 SaaS、工作台与高定产品',
      ['react-vite', 'nextjs-app', 'electron-desktop', 'tauri-desktop'], /shadcn(?!-vue)|radix\s*ui|lucide-react/i, true,
      '遵循 shadcn/ui 源码所有权架构：基础原语拆在 `src/components/ui/`，统一绑定 CSS 变量 Tokens 与 Lucide 图标（离线沙箱同时提供 `/ui-kit.css` + `/ui-kit.js` 兜底）'],
    ['shadcn-vue', 'shadcn-vue + Reka UI (Radix Vue) + Tailwind + Lucide', 'shadcn-vue', 'Vue 3 无头无障碍原语 + 完全透明的 Tailwind 组件源码', 'Vue 3 现代应用、设计系统驱动产品',
      ['vue3-vite', 'electron-desktop', 'tauri-desktop'], /shadcn-vue|reka\s*ui|radix-vue/i, true,
      '采用 Reka UI 无头无障碍语义 + `src/components/ui/` 可组合 `<script setup>` 原子组件，结合 Design Tokens 统一主题与焦点管理'],
    ['magic-aceternity', 'Magic UI + Aceternity 动效组件体系 + Lucide', 'Magic / Aceternity', '旗舰官网/产品发布页专属 Bento、光束边框、聚光卡片与微交互原语', '品牌官网、AI / Web3 / 开发者工具发布页与交互展厅',
      ['vanilla-esm', 'react-vite', 'nextjs-app', 'vue3-vite', 'astro-islands'], /magic\s*ui|aceternity|motion\s*primitives|framer\s*motion/i, true,
      '将 Bento 网格、光束卡片、聚光灯、数字滚动与 Built-in `ui-kit` + `motion-kit` 原语组合使用，严格遵守领域动效克制（仅动画 transform/opacity，单页最多 1 个 3D 舞台）'],
    ['element-plus', 'Element Plus (Vue 3 企业中后台组件库)', 'Element Plus', '覆盖复杂表格、树形、日期选择、表单校验的成熟企业 Vue 3 套件', '企业中后台、ERP / CRM / 运营管理平台',
      ['vue3-vite'], /element\s*plus|element-plus|element\s*ui/i, true,
      '使用 Element Plus CSS 变量覆写主题色（`--el-color-primary` 对齐 `--ff-color-primary`），表格/表单封装成领域业务组件并做好权限与空态处理'],
    ['naive-ui', 'Naive UI (Vue 3 轻量高颜值 TS 组件库)', 'Naive UI', '全 TypeScript 类型推导、精致暗黑/浅色主题与高性能虚拟列表', '开发者工具、现代 Vue 3 控制台与高密度仪表盘',
      ['vue3-vite'], /naive\s*ui|naive-ui/i, true,
      '通过 `NConfigProvider` `themeOverrides` 同步 Design Tokens，配合 `useMessage`/`useDialog` 实现无侵入反馈'],
    ['ant-design', 'Ant Design 5 (React 企业级组件体系)', 'Ant Design', 'Design Token 驱动的企业级数据表格、表单与金融级中后台标准', '复杂 B 端 SaaS、金融风控、运营后台',
      ['react-vite', 'nextjs-app'], /ant\s*design|\bantd\b|procomponents/i, true,
      '通过 `ConfigProvider` `theme.token` 注入品牌主色、圆角与字号梯度，杜绝默认蓝紫模板味'],
    ['daisyui', 'DaisyUI + Tailwind CSS（轻量语义组件类）', 'DaisyUI', '纯 CSS 语义类（btn/card/drawer/modal），零额外 JS 运行时负担', '轻量落地页、静态站、Astro / 服务端渲染应用',
      ['vanilla-esm', 'astro-islands', 'svelte-kit', 'vue3-vite', 'react-vite', 'capacitor-hybrid', 'electron-desktop', 'tauri-desktop'], /daisy\s*ui|daisyui/i, true,
      '通过语义类与自定义 Theme Tokens 构建界面，交互状态优先使用原生 `<dialog>` / `<details>` 保持零冗余 JS'],
    ['none', '不使用 UI 组件库（纯定制手写 CSS Tokens）', '无 UI 库', '100% 定制排版与原子样式，不注入内置 UI 组件样式，最大化视觉自由度', '纯艺术创意网站、极简编辑杂志、纯后端 API 项目',
      ['vanilla-esm', 'vue3-vite', 'react-vite', 'nextjs-app', 'astro-islands', 'svelte-kit', 'expo-rn', 'capacitor-hybrid', 'electron-desktop', 'tauri-desktop', 'none'], /不用\s*ui\s*库|不使用\s*ui\s*库|无\s*ui\s*库|纯手写\s*css|no\s*ui\s*lib/i, false,
      '不引入通用 UI 组件库，所有布局、卡片、按钮与图标均按 DESIGN.md 与 `.pipeline/design-tokens.css` 100% 定制手写'],
  ] as const
).map(([id, name, shortName, tagline, bestFor, compatibleFrontends, keywords, usesBuiltinUiKit, componentGuideline]) => ({
  id, name, shortName, tagline, bestFor, compatibleFrontends, keywords, usesBuiltinUiKit, componentGuideline,
}));

export const CSS_LIBRARIES: readonly CssLibraryOptionMeta[] = (
  [
    ['tailwindcss', 'Tailwind CSS v4（原子化实用类 + CSS-first @theme）', 'Tailwind v4', 'tailwindlabs/tailwindcss', '现代前端事实标准，零运行时开销、与 shadcn/ui & Vite/Next/Astro 深度契合', 'React / Vue 3 / Next.js / Astro / Svelte 现代工程项目', true, /tailwind|\btw\b|tailwindcss/i,
      '使用 Tailwind CSS v4（`@import "tailwindcss";` + `@theme` 映射到 `--ff-color-*` Design Tokens），零构建沙盒/原型层以同源 Token + `/ui-kit.css` 保底（严禁依赖外链 CDN `<script>`）'],
    ['unocss', 'UnoCSS（按需极速原子化 CSS 引擎）', 'UnoCSS', 'unocss/unocss', '毫秒级按需编译、兼容 Tailwind 预设且支持 Attributify 与纯 CSS Icons', 'Vue 3 / Vite / Svelte 追求极致构建速度与高自由度的项目', true, /\bunocss\b|uno\s*css|attributify/i,
      '使用 UnoCSS `presetWind3` + 主题 tokens 对齐 `--ff-*` 变量，组件高频组合抽为 `shortcuts` 避免模板类串冗长'],
    ['daisyui-tailwind', 'Tailwind CSS + DaisyUI（语义组件类 + 多主题引擎）', 'Tailwind + DaisyUI', 'saadeghi/daisyui', '在 Tailwind 原子类之上叠加语义化 `btn/card/modal/drawer` 类与一键换肤主题', '快速高颜值 SaaS、中后台、营销站与多主题切换应用', true, /daisy\s*ui|daisyui/i,
      '以 DaisyUI 语义组件类与主题变量承载结构，辅以 Tailwind 间距/栅格微调；在离线无构建预览中自动对齐 `/ui-kit.css` 语义类'],
    ['open-props-tokens', 'Open Props + 内置语义实用 CSS 层（零构建即跑）', 'Open Props Tokens', 'argyleink/open-props', '现代原生 CSS `@layer` + Open Props 比例尺变量 + 内置 `.ff-*` 栅格/卡片/间距实用类，无需打包器即可 100% 运行', '原生 ESM 零构建应用、离线沙箱极速交付与高保真原型直出', false, /open\s*props|css\s*tokens|原生\s*css|零构建\s*css/i,
      '按 `@layer tokens, base, utilities, components` 组织样式，复用 `/ui-kit.css` 内置语义实用类（`.ff-stack`/`.ff-row`/`.ff-grid-2`/`.ff-grid-3`/`.ff-card`/`.ff-btn`）与 `.pipeline/design-tokens.css` 变量'],
    ['css-modules', 'CSS Modules / Scoped CSS（强局部作用域隔离）', 'CSS Modules', 'css-modules/css-modules', '编译期局部哈希类名，100% 杜绝全局样式冲突与级联污染', '大型企业中台、独立组件库与多人并行维护的前端工程', true, /css\s*modules|scoped\s*css|module\.css/i,
      '每个业务模块配独立 `*.module.css`（或 Vue `<style scoped>`），仅引用全局 Design Token 变量，严禁跨模块覆盖全局选择器'],
    ['pico-classless', 'Pico CSS（极简语义化 HTML 轻量样式库）', 'Pico CSS', 'picocss/pico', '超轻量（~10KB）语义 HTML 即美，天然支持明暗双色与优雅表单/排版', '文档站、极客工具、技术博客与简洁内容型产品', false, /\bpico\s*css\b|picocss|classless\s*css/i,
      '优先使用语义化 HTML 标签（`<header>/<main>/<article>/<dialog>/<details>`）与精简 Token 覆写，保持极低 CSS 体积与高可读性'],
  ] as const
).map(([id, name, shortName, githubRepo, tagline, bestFor, requiresBuild, keywords, stylingGuideline]) => ({
  id, name, shortName, githubRepo, tagline, bestFor, requiresBuild, keywords, stylingGuideline,
}));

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

export function resolveFrameworkPlan(params: {
  requirement: string;
  targetType: TargetType;
  preferences?: StackPreferences | null;
}): ResolvedFrameworkPlan {
  const { requirement, targetType, preferences } = params;
  const lower = requirement.toLowerCase();

  const feExplicit = preferences?.frontendFramework && preferences.frontendFramework !== 'auto' ? preferences.frontendFramework : null;
  const feId: Exclude<FrontendFrameworkId, 'auto'> = feExplicit ?? (
    targetType === 'api' ? 'none'
      : targetType === 'desktop'
        ? (/\btauri\b|\brust\b/i.test(lower) ? 'tauri-desktop' : 'electron-desktop')
        : targetType === 'mobile'
          ? (/uni-?app|uniapp/i.test(lower) ? 'uniapp-miniprogram'
            : /小程序|\btaro\b|\bwxml\b|\bwxss\b|mini[\s-]?program/i.test(lower) ? 'taro-miniprogram'
            : /\bcapacitor\b|\bcordova\b|混合开发|hybrid\s*app|jsbridge/i.test(lower) ? 'capacitor-hybrid'
            : /\bflutter\b|\bdart\b/i.test(lower) ? 'flutter-mobile'
            : /原生\s*ios|\bswiftui\b|\buikit\b|ios\s*原生|iphone\s*原生/i.test(lower) ? 'ios-swiftui'
            : /原生\s*android|安卓原生|jetpack\s*compose|android\s*原生|\bkotlin\s+app\b/i.test(lower) ? 'android-compose'
            : 'expo-rn')
          : (FRONTEND_FRAMEWORKS.find((f) => !MOBILE_OR_NONE_FE.has(f.id) && f.keywords?.test(lower))?.id ?? 'vanilla-esm')
  );

  const beExplicit = preferences?.backendFramework && preferences.backendFramework !== 'auto' ? preferences.backendFramework : null;
  const beId: Exclude<BackendFrameworkId, 'auto'> = beExplicit ?? (BACKEND_FRAMEWORKS.find((b) => b.keywords?.test(lower))?.id ?? 'node-native');

  const dbExplicit = preferences?.database && preferences.database !== 'auto' ? preferences.database : null;
  const dbId: Exclude<DatabaseChoiceId, 'auto'> = dbExplicit ?? (
    beId === 'static-mock' ? 'none-mock' : /postgres|postgresql|\bpg\b|supabase/i.test(lower) ? 'postgresql' : 'sqlite'
  );

  const uiExplicit = preferences?.uiLibrary && preferences.uiLibrary !== 'auto' ? preferences.uiLibrary : null;
  const uiId: Exclude<UiLibraryId, 'auto'> = uiExplicit ?? (
    MOBILE_OR_NONE_FE.has(feId) ? 'none'
      : UI_LIBRARIES.find((u) => u.keywords?.test(lower))?.id
        ?? (feId === 'vue3-vite' ? 'shadcn-vue'
          : feId === 'react-vite' || feId === 'nextjs-app' ? 'shadcn-ui'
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
  const usesBuiltinUiKit = feId !== 'none' && feId !== 'expo-rn' && uiLibrary.usesBuiltinUiKit;
  const isStaticMockOnly = backend.id === 'static-mock';
  const inferred = { frontend: !feExplicit, backend: !beExplicit, database: !dbExplicit, uiLibrary: !uiExplicit, cssLibrary: !cssExplicit };

  const terminalFormFactor = inferTerminalFormFactor({ requirement, targetType, frontendFramework: frontend.id });
  const terminalProfile = getTerminalProfileSpec(terminalFormFactor);
  const tag = (inf: boolean) => (inf ? 'auto-matched' : 'user-selected');
  const sandboxNote = frontend.id === 'vanilla-esm' && (backend.id === 'node-native' || backend.id === 'static-mock')
    ? 'Zero-dependency runtime aligns natively with the pre-scaffolded sandbox scripts (`typecheck`, `test`, `build`, `e2e`, `healthcheck`).'
    : 'Align architecture & module layout to the selected stack while keeping `package.json` verification scripts (`typecheck`, `test`, `build`, `e2e`, `healthcheck`) executable and green inside the workspace sandbox.';

  const promptBlock = [
    `Dynamic Framework, Terminal Form-Factor, CSS/UI Library & Modular Architecture Plan:`,
    `- Target Terminal: ${terminalProfile.label} (${terminalProfile.shortBadge})`,
    `- Frontend: ${frontend.name} (${tag(inferred.frontend)})`,
    `- CSS Styling Library: ${cssLibrary.name} [${cssLibrary.githubRepo}] (${tag(inferred.cssLibrary)})`,
    `- CSS Library Guideline: ${cssLibrary.stylingGuideline}`,
    `- UI Component & Icon Library: ${uiLibrary.name} (${tag(inferred.uiLibrary)})`,
    `- UI Library Guideline: ${uiLibrary.componentGuideline}`,
    `- Backend: ${backend.name} (${tag(inferred.backend)})`,
    `- Database: ${database.name} (${tag(inferred.database)})`,
    `- Frontend Modular Split: ${frontend.moduleLayout}`,
    `- Frontend Abstraction Rule: ${frontend.abstractionRule}`,
    `- Backend Modular Split: ${backend.moduleLayout}`,
    `- Backend Abstraction Rule: ${backend.abstractionRule}`,
    `- DB & Table Standards: snake_case tables/columns, mandatory id/created_at/updated_at (+ version/deleted_at where needed), integer cents or DECIMAL (NEVER FLOAT/DOUBLE) for money, UTC timestamps, composite indexes + cursor/keyset pagination (zero N+1 / zero SELECT *), forward-compatible migrations inside ACID transactions.`,
    `- Maintainability & Robustness Invariants: Strictly separate Domain -> Service/State -> Adapter -> UI Components (<=300 lines/file, <=60 lines/fn, zero circular dependencies, explicit error boundaries). ${sandboxNote}`,
  ].join('\n');

  const charterBlock = [
    `### Selected Stack Blueprint (Dynamic Framework, Terminal, CSS & UI Library Contract)`,
    `- **Target Terminal**: ${terminalProfile.label}`,
    `- **Frontend**: ${frontend.name} — ${frontend.moduleLayout}`,
    `- **CSS Styling Library**: ${cssLibrary.name} — ${cssLibrary.stylingGuideline}`,
    `- **UI Library & Icons**: ${uiLibrary.name} — ${uiLibrary.componentGuideline}`,
    `- **Frontend Abstraction**: ${frontend.abstractionRule}`,
    `- **Backend**: ${backend.name} — ${backend.moduleLayout}`,
    `- **Backend Abstraction**: ${backend.abstractionRule}`,
    `- **Storage**: ${database.name}`,
  ].join('\n');

  return {
    frontend, backend, database, uiLibrary, cssLibrary,
    terminalFormFactor, terminalProfile, usesBuiltinUiKit, isStaticMockOnly,
    inferred, promptBlock, charterBlock,
  };
}
