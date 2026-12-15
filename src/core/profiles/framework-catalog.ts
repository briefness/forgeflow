/**
 * Isomorphic Dynamic Framework & Modular Architecture Catalog (`src/core/profiles/framework-catalog.ts`).
 *
 * 100% browser- and Node-safe (zero `node:*` imports) so both the Vue 3 Web UI (live inference &
 * dynamic framework selector) and the backend S1–S4 orchestrator share one single source of truth.
 */
import type { TargetType } from '../types.js';
import {
  getTerminalProfileSpec,
  inferTerminalFormFactor,
  type TerminalFormFactor,
  type TerminalProfileSpec,
} from './terminal-standards.js';

export type FrontendFrameworkId =
  | 'auto'
  | 'vanilla-esm'
  | 'vue3-vite'
  | 'react-vite'
  | 'nextjs-app'
  | 'astro-islands'
  | 'svelte-kit'
  | 'expo-rn'
  | 'taro-miniprogram'
  | 'uniapp-miniprogram'
  | 'flutter-mobile'
  | 'ios-swiftui'
  | 'android-compose'
  | 'none';

export type BackendFrameworkId =
  | 'auto'
  | 'static-mock'
  | 'node-native'
  | 'hono-ts'
  | 'fastify-ts'
  | 'express-ts'
  | 'nestjs-ts'
  | 'python-fastapi'
  | 'go-gin';

export type DatabaseChoiceId = 'auto' | 'none-mock' | 'sqlite' | 'postgresql';

export type UiLibraryId =
  | 'auto'
  | 'forgeflow-ui'
  | 'shadcn-ui'
  | 'shadcn-vue'
  | 'magic-aceternity'
  | 'element-plus'
  | 'naive-ui'
  | 'ant-design'
  | 'daisyui'
  | 'none';

export type CssLibraryId =
  | 'auto'
  | 'tailwindcss'
  | 'unocss'
  | 'daisyui-tailwind'
  | 'open-props-tokens'
  | 'css-modules'
  | 'pico-classless';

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

export const FRONTEND_FRAMEWORKS: readonly FrameworkOptionMeta<Exclude<FrontendFrameworkId, 'auto'>>[] = [
  {
    id: 'vanilla-esm',
    name: '原生 ES Modules + CSS Tokens（零构建极速）',
    shortName: '原生 ESM',
    tagline: '零打包依赖、秒级启动、直接复用 ForgeFlow 120fps 动效与 WebGL 引擎',
    bestFor: '品牌官网、交互展示页、高稳态轻量 Web 应用',
    keywords: /原生\s*js|vanilla|零依赖|无框架|纯\s*html/i,
    moduleLayout:
      '`public/domain/*.js`（纯业务规则/格式化）、`public/adapters/*.js`（API/Mock/Storage 适配器）、`public/state/*.js`（有限状态机）、`public/ui/*.js`（独立视图组件，单文件 <=300 行）',
    abstractionRule:
      '视图层严禁直接操作 `fetch`/`localStorage`；通过 `adapters/` 抽象数据端口，使用 XSS 安全的 DOM 工厂函数渲染',
  },
  {
    id: 'vue3-vite',
    name: 'Vue 3 (<script setup>) + TypeScript + Vite + Tailwind',
    shortName: 'Vue 3',
    tagline: '响应式组合式 API、高内聚 Composables 与清晰组件边界',
    bestFor: '中大型 Web 应用、管理工作台、交互式工具产品',
    keywords: /\bvue\b|vue\s*3|nuxt|pinia|element\s*plus|naive\s*ui/i,
    moduleLayout:
      '`src/domain/`（纯 TS 类型与领域逻辑）、`src/services/`（API/Repository 适配）、`src/composables/`（可复用 `use*` 状态与副作用抽象）、`src/components/`（无业务逻辑的纯展示组件）、`src/views/`（页面编排）',
    abstractionRule:
      '全部组件采用 `<script setup lang="ts">`，业务逻辑下沉至 `composables/` 与 `domain/`，禁止在模板中写复杂计算或直接使用 `v-html`',
  },
  {
    id: 'react-vite',
    name: 'React 19 + TypeScript + Vite + Tailwind',
    shortName: 'React + Vite',
    tagline: '声明式组件树、自定义 Hooks 抽象与庞大生态兼容',
    bestFor: '现代 SaaS 应用、复杂交互前端与组件库驱动产品',
    keywords: /\breact\b|shadcn|radix|zustand|tanstack/i,
    moduleLayout:
      '`src/domain/`（纯 TS 领域模型与不变量）、`src/adapters/`（Typed API/Storage 端口）、`src/hooks/`（状态与数据流自定义 Hooks）、`src/components/`（可复用原子/业务组件）、`src/features/`（按领域垂直切片）',
    abstractionRule:
      '按 Feature 垂直拆分模块，严格分离容器/状态 Hook 与纯展示组件，禁止 `dangerouslySetInnerHTML` 与巨型单文件组件',
  },
  {
    id: 'nextjs-app',
    name: 'Next.js App Router + TypeScript + Tailwind',
    shortName: 'Next.js',
    tagline: '全栈 SSR/RSC 首屏极速与 SEO 友好架构',
    bestFor: '内容营销官网、SEO 敏感产品、一体化全栈 Web 平台',
    keywords: /\bnext\.?js\b|app\s*router|\brsc\b|server\s*components|\bssr\b/i,
    moduleLayout:
      '`app/`（路由段与 Server/Client 边界）、`src/domain/`（纯领域规则）、`src/server/`（服务端数据访问与校验）、`src/components/`（共享 UI 原语）、`src/lib/`（公共工具）',
    abstractionRule:
      '默认 Server Components，仅将交互叶子节点标记 `"use client"`；所有输入边界在服务端做 Schema 校验',
  },
  {
    id: 'astro-islands',
    name: 'Astro Islands + TypeScript + Tailwind',
    shortName: 'Astro',
    tagline: '默认零 JS 极致首屏性能 + 按需水合交互孤岛',
    bestFor: '品牌官网、文档站、博客、营销落地页',
    keywords: /\bastro\b|静态博客|文档站|islands\s*architecture/i,
    moduleLayout:
      '`src/layouts/`（版面外壳）、`src/sections/`（静态内容区块）、`src/islands/`（按需水合交互岛）、`src/data/`（类型化内容源）、`src/styles/`（Design Tokens）',
    abstractionRule:
      '静态内容零客户端 JS，交互模块通过独立 Island 组件隔离，保持极小 Bundle 与满分 Core Web Vitals',
  },
  {
    id: 'svelte-kit',
    name: 'Svelte 5 (Runes) + SvelteKit + TypeScript',
    shortName: 'SvelteKit',
    tagline: '编译期细粒度响应、极小运行时与丝滑内置过渡',
    bestFor: '高帧率交互应用、轻量全栈工具与创意展示站',
    keywords: /\bsvelte\b|sveltekit/i,
    moduleLayout:
      '`src/lib/domain/`（纯领域模块）、`src/lib/stores/`（Runes 状态抽象）、`src/lib/components/`（UI 组件）、`src/routes/`（页面与服务端加载）',
    abstractionRule:
      '使用 `$state`/`$derived` 显式管理状态，领域计算与 UI 组件解耦',
  },
  {
    id: 'expo-rn',
    name: 'Expo (React Native) + TypeScript',
    shortName: 'Expo RN',
    tagline: 'iOS / Android 跨端原生体验与统一导航手势',
    bestFor: '移动端 App（iOS / Android）',
    keywords: /\bexpo\b|react\s*native|移动端|\bios\b|\bandroid\b|手机\s*app/i,
    moduleLayout:
      '`app/src/domain/`、`app/src/api-client.ts`、`app/src/state.ts`、`app/src/components/`、`app/src/screens/`',
    abstractionRule:
      '统一 44pt 触控热区与 SafeArea 适配，长列表虚拟化，网络请求与离线状态通过独立适配器隔离，敏感凭据走 SecureStore',
  },
  {
    id: 'taro-miniprogram',
    name: 'Taro 4 (React/TS) 小程序（微信 / 支付宝 / 抖音）',
    shortName: 'Taro 小程序',
    tagline: '主包 <=2MB 分包治理、胶囊按钮避让、差量 setData 与多端小程序编译',
    bestFor: '微信小程序、支付宝小程序、抖音小程序与多端轻应用',
    keywords: /微信小程序|支付宝小程序|抖音小程序|小程序|\btaro\b|\bwxml\b|\bwxss\b|mini[\s-]?program/i,
    moduleLayout:
      '`src/app.config.ts`（主包 + `subPackages` 分包 + `tabBar`）、`src/domain/`、`src/adapters/wx-request.ts`、`src/pages/`、`src/subpackages/`、`src/components/`',
    abstractionRule:
      '严禁依赖浏览器 DOM/Window API；主包 <=2MB 强制分包与按需注入；顶部导航动态避让微信右上角胶囊；`setData` 仅传最小差量路径',
  },
  {
    id: 'uniapp-miniprogram',
    name: 'UniApp (Vue 3 + TS) 多端小程序与 H5',
    shortName: 'UniApp 小程序',
    tagline: 'Vue 3 `<script setup>` 语法一套代码编译微信小程序 / H5 / App',
    bestFor: 'Vue 生态微信小程序、多端营销与交易小程序',
    keywords: /uni-?app|uniapp/i,
    moduleLayout:
      '`src/pages.json`（路由与 `subPackages` 分包）、`src/domain/`、`src/services/request.ts`、`src/stores/`、`src/pages/`、`src/components/`',
    abstractionRule:
      '全量使用 `uni.*` 跨端 API 适配器，严禁直调浏览器 `window`/`document`；主包 <=2MB 分包并适配状态栏/胶囊/底部安全区',
  },
  {
    id: 'flutter-mobile',
    name: 'Flutter (Dart) 跨端原生高性能 App',
    shortName: 'Flutter',
    tagline: 'Impeller/Skia 自绘 120fps 一致体验、Clean Architecture 与强类型状态管理',
    bestFor: '高性能视觉一致 iOS / Android 跨端 App',
    keywords: /\bflutter\b|\bdart\b/i,
    moduleLayout:
      '`lib/domain/`（Entities & UseCases）、`lib/data/`（Repositories & Dio Adapters）、`lib/presentation/`（Riverpod/Bloc + Widgets）',
    abstractionRule:
      '长列表强制 `ListView.builder` 懒加载，优先 `const` Widget 减少重建，敏感存储走 `flutter_secure_storage`',
  },
  {
    id: 'ios-swiftui',
    name: '原生 iOS (SwiftUI + Swift Concurrency)',
    shortName: '原生 iOS',
    tagline: '严格遵循 Apple HIG、@MainActor 并发安全与 Keychain 硬件级加密',
    bestFor: '原生 iPhone / iPad 高品质应用',
    keywords: /原生\s*ios|\bswiftui\b|\buikit\b|ios\s*原生|iphone\s*原生/i,
    moduleLayout:
      '`Sources/Domain/`、`Sources/Data/`（URLSession + Keychain）、`Sources/Presentation/`（MVVM `@Observable` ViewModels + SwiftUI Views）',
    abstractionRule:
      'UI 更新严格 `@MainActor`，异步采用 `async/await` 结构化并发与 `[weak self]` 防循环引用，凭据只存 Keychain Services',
  },
  {
    id: 'android-compose',
    name: '原生 Android (Kotlin + Jetpack Compose · Material 3)',
    shortName: '原生 Android',
    tagline: 'Material 3 设计语言、StateFlow 单向数据流与 Room + Keystore 安全存储',
    bestFor: '原生 Android 手机与平板应用',
    keywords: /原生\s*android|安卓原生|jetpack\s*compose|android\s*原生|\bkotlin\s+app\b/i,
    moduleLayout:
      '`app/src/main/java/.../domain/`、`data/`（Room + EncryptedSharedPreferences）、`ui/`（Compose 无状态组件 + ViewModel StateFlow）',
    abstractionRule:
      '遵循 UDF 单向数据流与 State Hoisting，`LazyColumn` 必配稳定 key，适配 Edge-to-Edge WindowInsets 与 R8 混淆',
  },
  {
    id: 'none',
    name: '无前端界面（纯 API / 后台服务）',
    shortName: '纯后端',
    tagline: '专注接口契约、数据一致性与高并发吞吐',
    bestFor: 'REST / RPC 微服务、任务调度、网关服务',
    keywords: /纯后端|无前端|headless|微服务|纯\s*api/i,
    moduleLayout: '无需前端目录，专注服务端模块分层与 OpenAPI 契约',
    abstractionRule: '通过清晰的 DTO/Schema 契约与错误码对外暴露能力',
  },
];

export const BACKEND_FRAMEWORKS: readonly FrameworkOptionMeta<Exclude<BackendFrameworkId, 'auto'>>[] = [
  {
    id: 'static-mock',
    name: '纯前端 Mock 适配器（无需后端服务）',
    shortName: '纯前端 Mock',
    tagline: '客户端 Repository 抽象 + 本地持久化，零后端部署负担',
    bestFor: '官网展示页、交互原型、纯静态工具页',
    keywords: /不要后端|无后端|无需后端|纯\s*web|纯页面|纯前端|数据可以\s*mock|mock\s*数据|static\s*only|no\s*backend/i,
    moduleLayout:
      '`public/mocks/`（结构化领域种子数据）、`public/adapters/mock-*-repository.js`（可无缝切换真实 API 的仓储接口）、`public/state/`（客户端状态机）',
    abstractionRule:
      '即使采用 Mock 数据也必须通过 Repository 接口封装，未来接入真实后端只需替换适配器而零改 UI',
  },
  {
    id: 'node-native',
    name: 'Node.js 22 原生 HTTP + node:sqlite（零依赖稳态）',
    shortName: 'Node Native',
    tagline: '零三方框架漏洞、内置 SQLite WAL、最快冷启动与沙箱稳定性',
    bestFor: '轻量全栈应用、本地优先工具、高可靠内部系统',
    keywords: /node\s*原生|零依赖后端|node:http|node:sqlite/i,
    moduleLayout:
      '`src/domain/`（纯领域服务与校验）、`src/repositories/`（SQL 参数化仓储）、`src/cache.mjs` & `src/resilience.mjs`（缓存/幂等/熔断）、`src/routes/`（路由分组）、`src/server.mjs`（组合根）',
    abstractionRule:
      '路由层严禁写 SQL 与业务分支；所有存储、缓存、事件通过 Port 接口注入，支持单测独立运行',
  },
  {
    id: 'hono-ts',
    name: 'Hono + TypeScript + Zod',
    shortName: 'Hono',
    tagline: '超轻量 Web Standard 路由、端到端类型推导与边缘兼容',
    bestFor: '现代 TypeScript API、Cloudflare Workers / Node 通用后端',
    keywords: /\bhono\b|cloudflare\s*workers|edge\s*api/i,
    moduleLayout:
      '`src/domain/`、`src/services/`、`src/repositories/`、`src/routes/*.ts`（按资源拆分 Hono 子路由）、`src/middleware/`（鉴权/限流/错误处理）',
    abstractionRule:
      '使用 Zod 统一请求校验与错误格式化，子路由按业务聚合根拆分并注入 Service 实例',
  },
  {
    id: 'fastify-ts',
    name: 'Fastify + TypeScript + JSON Schema',
    shortName: 'Fastify',
    tagline: '高性能插件化架构、原生 Schema 序列化加速与结构化日志',
    bestFor: '高吞吐 Node.js API 与企业级后端服务',
    keywords: /\bfastify\b/i,
    moduleLayout:
      '`src/plugins/`（DB/Cache/Auth 封装）、`src/modules/<feature>/`（routes + service + repo + schema 垂直模块）、`src/shared/`（错误与观测）',
    abstractionRule:
      '采用 Fastify Plugin 封装边界，按业务域垂直分模块，所有接口声明显式输入/输出 Schema',
  },
  {
    id: 'express-ts',
    name: 'Express + TypeScript',
    shortName: 'Express',
    tagline: '成熟稳定的中间件生态与极低团队上手成本',
    bestFor: '传统 Node.js Web 服务与存量团队协作项目',
    keywords: /\bexpress\b/i,
    moduleLayout:
      '`src/routes/`、`src/controllers/`、`src/services/`、`src/repositories/`、`src/middleware/`（统一错误处理与安全头）',
    abstractionRule:
      '严格三层解耦（Controller 仅做参数与响应映射，Service 承载业务编排，Repository 负责数据持久化）',
  },
  {
    id: 'nestjs-ts',
    name: 'NestJS (TypeScript Modular DI)',
    shortName: 'NestJS',
    tagline: '强约束依赖注入、模块化域隔离与企业级可维护性',
    bestFor: '复杂多域企业后端、多人协作中台系统',
    keywords: /\bnest\.?js\b|nestjs/i,
    moduleLayout:
      '`src/modules/<domain>/`（`*.module.ts` / `*.controller.ts` / `*.service.ts` / `*.repository.ts` / `dto/`）、`src/common/`（Guards/Filters/Interceptors）',
    abstractionRule:
      '禁止跨模块直接访问他域数据库表，模块间仅通过导出 Service 接口通信',
  },
  {
    id: 'python-fastapi',
    name: 'Python 3.12 + FastAPI + Pydantic v2',
    shortName: 'FastAPI',
    tagline: '自动 OpenAPI 文档、强类型数据校验与 AI/数据生态无缝衔接',
    bestFor: 'AI 应用后端、数据服务、Python 团队主力后端',
    keywords: /\bfastapi\b|\bpython\b|pydantic|uvicorn|\bdjango\b|\bflask\b/i,
    moduleLayout:
      '`app/domain/`、`app/schemas/`（Pydantic DTO）、`app/repositories/`、`app/services/`、`app/api/routes/`、`app/core/`（配置/安全/依赖注入）',
    abstractionRule:
      '利用 FastAPI `Depends` 注入仓储与服务，严格分离 ORM/SQL 模型与 Pydantic API Schema',
  },
  {
    id: 'go-gin',
    name: 'Go 1.23 + Gin / net/http (Clean Layout)',
    shortName: 'Go (Gin)',
    tagline: '极低内存占用、原生高并发 Goroutine 与单二进制交付',
    bestFor: '高并发网关、基础架构服务、低延迟核心 API',
    keywords: /\bgolang\b|\bgo\s+gin\b|\bgin\b|\bchi\b|\bfiber\b|go\s*后端/i,
    moduleLayout:
      '`cmd/server/main.go`、`internal/domain/`、`internal/service/`、`internal/repository/`、`internal/handler/`、`internal/middleware/`',
    abstractionRule:
      '依赖倒置：在 `domain/` 定义 Repository Interface，在 `repository/` 实现持久化，所有 I/O 传递 `context.Context`',
  },
];

export const DATABASE_CHOICES: readonly {
  id: Exclude<DatabaseChoiceId, 'auto'>;
  name: string;
  shortName: string;
  tagline: string;
}[] = [
  { id: 'none-mock', name: '无数据库（客户端 Mock / localStorage）', shortName: '无 DB (Mock)', tagline: '纯前端演示与静态站，零持久化运维负担' },
  { id: 'sqlite', name: 'SQLite (WAL 模式 · 零运维嵌入式)', shortName: 'SQLite WAL', tagline: '单机高可靠 ACID 事务、零外部依赖立即可跑' },
  { id: 'postgresql', name: 'PostgreSQL（生产级关系数据库）', shortName: 'PostgreSQL', tagline: '多节点并发、复杂索引与 JSONB 扩展能力' },
];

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

export const UI_LIBRARIES: readonly UiLibraryOptionMeta[] = [
  {
    id: 'forgeflow-ui',
    name: '内置 ForgeFlow UI + Lucide 风格图标库（零依赖开箱即用）',
    shortName: '内置 UI Kit',
    tagline: '受 shadcn/ui、Radix、Lucide、Sonner 启发，离线沙箱 100% 同构可用',
    bestFor: '原生 ESM / 快速高保真原型与免构建 Web 应用',
    compatibleFrontends: ['vanilla-esm', 'astro-islands', 'vue3-vite', 'react-vite', 'nextjs-app', 'svelte-kit'],
    keywords: /内置组件|forgeflow\s*ui|零依赖组件|ui-kit/i,
    usesBuiltinUiKit: true,
    componentGuideline:
      '直接复用内置 `/ui-kit.css` + `/ui-kit.js`（`.ff-btn` / `.ff-card` / `.ff-badge` / `.ff-input` / `.ff-table` / `.ff-kpi` / `<i data-ff-icon="shield-check"></i>` / `ForgeFlowUI.toast` / `openOverlay` / `[data-ff-accordion]`），严禁用手写粗糙 SVG 或 Emoji 替代矢量图标',
  },
  {
    id: 'shadcn-ui',
    name: 'shadcn/ui + Radix Primitives + Tailwind + Lucide',
    shortName: 'shadcn/ui',
    tagline: '开源可复制源码组件标准（v0/Lovable 同款），完全可控且 AI 友好',
    bestFor: 'React / Next.js 现代 SaaS、工作台与高定产品',
    compatibleFrontends: ['react-vite', 'nextjs-app'],
    keywords: /shadcn(?!-vue)|radix\s*ui|lucide-react/i,
    usesBuiltinUiKit: true,
    componentGuideline:
      '遵循 shadcn/ui 源码所有权架构：将基础原语拆在 `src/components/ui/`（Button/Card/Dialog/Drawer/Tabs/Badge/Toast + CVA 变体），统一绑定 CSS 变量 Tokens 与 Lucide 图标（离线沙箱同时提供 `/ui-kit.css` + `/ui-kit.js` 同源原语兜底）',
  },
  {
    id: 'shadcn-vue',
    name: 'shadcn-vue + Reka UI (Radix Vue) + Tailwind + Lucide',
    shortName: 'shadcn-vue',
    tagline: 'Vue 3 无头无障碍原语 + 完全透明的 Tailwind 组件源码',
    bestFor: 'Vue 3 现代应用、设计系统驱动产品',
    compatibleFrontends: ['vue3-vite'],
    keywords: /shadcn-vue|reka\s*ui|radix-vue/i,
    usesBuiltinUiKit: true,
    componentGuideline:
      '采用 Reka UI 无头无障碍语义 + `src/components/ui/` 可组合 `<script setup>` 原子组件，结合 Design Tokens 统一主题与焦点管理',
  },
  {
    id: 'magic-aceternity',
    name: 'Magic UI + Aceternity 动效组件体系 + Lucide',
    shortName: 'Magic / Aceternity',
    tagline: '旗舰官网/产品发布页专属 Bento、光束边框、聚光卡片与微交互原语',
    bestFor: '品牌官网、AI / Web3 / 开发者工具发布页与交互展厅',
    compatibleFrontends: ['vanilla-esm', 'react-vite', 'nextjs-app', 'vue3-vite', 'astro-islands'],
    keywords: /magic\s*ui|aceternity|motion\s*primitives|framer\s*motion/i,
    usesBuiltinUiKit: true,
    componentGuideline:
      '将 Bento 网格、光束卡片、聚光灯、数字滚动与 Built-in `ui-kit` + `motion-kit` 原语组合使用，严格遵守领域动效克制（仅动画 transform/opacity，单页最多 1 个 3D 舞台）',
  },
  {
    id: 'element-plus',
    name: 'Element Plus (Vue 3 企业中后台组件库)',
    shortName: 'Element Plus',
    tagline: '覆盖复杂表格、树形、日期选择、表单校验的成熟企业 Vue 3 套件',
    bestFor: '企业中后台、ERP / CRM / 运营管理平台',
    compatibleFrontends: ['vue3-vite'],
    keywords: /element\s*plus|element-plus|element\s*ui/i,
    usesBuiltinUiKit: true,
    componentGuideline:
      '使用 Element Plus CSS 变量覆写主题色（`--el-color-primary` 对齐 `--ff-color-primary`），表格/表单封装成领域业务组件并做好权限与空态处理',
  },
  {
    id: 'naive-ui',
    name: 'Naive UI (Vue 3 轻量高颜值 TS 组件库)',
    shortName: 'Naive UI',
    tagline: '全 TypeScript 类型推导、精致暗黑/浅色主题与高性能虚拟列表',
    bestFor: '开发者工具、现代 Vue 3 控制台与高密度仪表盘',
    compatibleFrontends: ['vue3-vite'],
    keywords: /naive\s*ui|naive-ui/i,
    usesBuiltinUiKit: true,
    componentGuideline:
      '通过 `NConfigProvider` `themeOverrides` 同步 Design Tokens，配合 `useMessage`/`useDialog` 实现无侵入反馈',
  },
  {
    id: 'ant-design',
    name: 'Ant Design 5 (React 企业级组件体系)',
    shortName: 'Ant Design',
    tagline: 'Design Token 驱动的企业级数据表格、表单与金融级中后台标准',
    bestFor: '复杂 B 端 SaaS、金融风控、运营后台',
    compatibleFrontends: ['react-vite', 'nextjs-app'],
    keywords: /ant\s*design|\bantd\b|procomponents/i,
    usesBuiltinUiKit: true,
    componentGuideline:
      '通过 `ConfigProvider` `theme.token` 注入品牌主色、圆角与字号梯度，杜绝默认蓝紫模板味',
  },
  {
    id: 'daisyui',
    name: 'DaisyUI + Tailwind CSS（轻量语义组件类）',
    shortName: 'DaisyUI',
    tagline: '纯 CSS 语义类（btn/card/drawer/modal），零额外 JS 运行时负担',
    bestFor: '轻量落地页、静态站、Astro / 服务端渲染应用',
    compatibleFrontends: ['vanilla-esm', 'astro-islands', 'svelte-kit', 'vue3-vite', 'react-vite'],
    keywords: /daisy\s*ui|daisyui/i,
    usesBuiltinUiKit: true,
    componentGuideline:
      '通过语义类与自定义 Theme Tokens 构建界面，交互状态优先使用原生 `<dialog>` / `<details>` 保持零冗余 JS',
  },
  {
    id: 'none',
    name: '不使用 UI 组件库（纯定制手写 CSS Tokens）',
    shortName: '无 UI 库',
    tagline: '100% 定制排版与原子样式，不注入内置 UI 组件样式，最大化视觉自由度',
    bestFor: '纯艺术创意网站、极简编辑杂志、纯后端 API 项目',
    compatibleFrontends: ['vanilla-esm', 'vue3-vite', 'react-vite', 'nextjs-app', 'astro-islands', 'svelte-kit', 'expo-rn', 'none'],
    keywords: /不用\s*ui\s*库|不使用\s*ui\s*库|无\s*ui\s*库|纯手写\s*css|no\s*ui\s*lib/i,
    usesBuiltinUiKit: false,
    componentGuideline:
      '不引入通用 UI 组件库，所有布局、卡片、按钮与图标均按 DESIGN.md 与 `.pipeline/design-tokens.css` 100% 定制手写',
  },
];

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

export const CSS_LIBRARIES: readonly CssLibraryOptionMeta[] = [
  {
    id: 'tailwindcss',
    name: 'Tailwind CSS v4（原子化实用类 + CSS-first @theme）',
    shortName: 'Tailwind v4',
    githubRepo: 'tailwindlabs/tailwindcss',
    tagline: '现代前端事实标准，零运行时开销、与 shadcn/ui & Vite/Next/Astro 深度契合',
    bestFor: 'React / Vue 3 / Next.js / Astro / Svelte 现代工程项目',
    requiresBuild: true,
    keywords: /tailwind|\btw\b|tailwindcss/i,
    stylingGuideline:
      '使用 Tailwind CSS v4（`@import "tailwindcss";` + `@theme` 映射到 `--ff-color-*` Design Tokens）编写布局与状态样式，零构建沙盒/原型层以同源 Token + `/ui-kit.css` 实用类保底（严禁依赖外链 CDN `<script>`）',
  },
  {
    id: 'unocss',
    name: 'UnoCSS（按需极速原子化 CSS 引擎）',
    shortName: 'UnoCSS',
    githubRepo: 'unocss/unocss',
    tagline: '毫秒级按需编译、兼容 Tailwind 预设且支持 Attributify 与纯 CSS Icons',
    bestFor: 'Vue 3 / Vite / Svelte 追求极致构建速度与高自由度的项目',
    requiresBuild: true,
    keywords: /\bunocss\b|uno\s*css|attributify/i,
    stylingGuideline:
      '使用 UnoCSS `presetWind3` + 主题 tokens 对齐 `--ff-*` 变量，组件高频组合抽为 `shortcuts` 避免模板类串冗长',
  },
  {
    id: 'daisyui-tailwind',
    name: 'Tailwind CSS + DaisyUI（语义组件类 + 多主题引擎）',
    shortName: 'Tailwind + DaisyUI',
    githubRepo: 'saadeghi/daisyui',
    tagline: '在 Tailwind 原子类之上叠加语义化 `btn/card/modal/drawer` 类与一键换肤主题',
    bestFor: '快速高颜值 SaaS、中后台、营销站与多主题切换应用',
    requiresBuild: true,
    keywords: /daisy\s*ui|daisyui/i,
    stylingGuideline:
      '以 DaisyUI 语义组件类与主题变量承载结构，辅以 Tailwind 间距/栅格微调；在离线无构建预览中自动对齐 `/ui-kit.css` 语义类',
  },
  {
    id: 'open-props-tokens',
    name: 'Open Props + 内置语义实用 CSS 层（零构建即跑）',
    shortName: 'Open Props Tokens',
    githubRepo: 'argyleink/open-props',
    tagline: '现代原生 CSS `@layer` + Open Props 比例尺变量 + 内置 `.ff-*` 栅格/卡片/间距实用类，无需打包器即可 100% 运行',
    bestFor: '原生 ESM 零构建应用、离线沙箱极速交付与高保真原型直出',
    requiresBuild: false,
    keywords: /open\s*props|css\s*tokens|原生\s*css|零构建\s*css/i,
    stylingGuideline:
      '按 `@layer tokens, base, utilities, components` 组织样式，复用 `/ui-kit.css` 内置语义实用类（`.ff-stack` / `.ff-row` / `.ff-grid-2` / `.ff-grid-3` / `.ff-card` / `.ff-btn`）与 `.pipeline/design-tokens.css` 变量，告别散乱手写重复样式',
  },
  {
    id: 'css-modules',
    name: 'CSS Modules / Scoped CSS（强局部作用域隔离）',
    shortName: 'CSS Modules',
    githubRepo: 'css-modules/css-modules',
    tagline: '编译期局部哈希类名，100% 杜绝全局样式冲突与级联污染',
    bestFor: '大型企业中台、独立组件库与多人并行维护的前端工程',
    requiresBuild: true,
    keywords: /css\s*modules|scoped\s*css|module\.css/i,
    stylingGuideline:
      '每个业务模块配独立 `*.module.css`（或 Vue `<style scoped>`），仅引用全局 Design Token 变量，严禁跨模块覆盖全局选择器',
  },
  {
    id: 'pico-classless',
    name: 'Pico CSS（极简语义化 HTML 轻量样式库）',
    shortName: 'Pico CSS',
    githubRepo: 'picocss/pico',
    tagline: '超轻量（~10KB）语义 HTML 即美，天然支持明暗双色与优雅表单/排版',
    bestFor: '文档站、极客工具、技术博客与简洁内容型产品',
    requiresBuild: false,
    keywords: /\bpico\s*css\b|picocss|classless\s*css/i,
    stylingGuideline:
      '优先使用语义化 HTML 标签（`<header>/<main>/<article>/<dialog>/<details>`）与精简 Token 覆写，保持极低 CSS 体积与高可读性',
  },
];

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
  inferred: {
    frontend: boolean;
    backend: boolean;
    database: boolean;
    uiLibrary: boolean;
    cssLibrary: boolean;
  };
  promptBlock: string;
  charterBlock: string;
}

const VALID_FRONTEND_IDS = new Set<string>(['auto', ...FRONTEND_FRAMEWORKS.map((f) => f.id)]);
const VALID_BACKEND_IDS = new Set<string>(['auto', ...BACKEND_FRAMEWORKS.map((b) => b.id)]);
const VALID_DB_IDS = new Set<string>(['auto', ...DATABASE_CHOICES.map((d) => d.id)]);
const VALID_UI_IDS = new Set<string>(['auto', ...UI_LIBRARIES.map((u) => u.id)]);
const VALID_CSS_IDS = new Set<string>(['auto', ...CSS_LIBRARIES.map((c) => c.id)]);

export function normalizeStackPreferences(raw?: StackPreferences | null): StackPreferences | null {
  if (!raw || typeof raw !== 'object') return null;
  const fe =
    typeof raw.frontendFramework === 'string' && VALID_FRONTEND_IDS.has(raw.frontendFramework)
      ? (raw.frontendFramework as FrontendFrameworkId)
      : undefined;
  const be =
    typeof raw.backendFramework === 'string' && VALID_BACKEND_IDS.has(raw.backendFramework)
      ? (raw.backendFramework as BackendFrameworkId)
      : undefined;
  const db =
    typeof raw.database === 'string' && VALID_DB_IDS.has(raw.database)
      ? (raw.database as DatabaseChoiceId)
      : undefined;
  const ui =
    typeof raw.uiLibrary === 'string' && VALID_UI_IDS.has(raw.uiLibrary)
      ? (raw.uiLibrary as UiLibraryId)
      : undefined;
  const css =
    typeof raw.cssLibrary === 'string' && VALID_CSS_IDS.has(raw.cssLibrary)
      ? (raw.cssLibrary as CssLibraryId)
      : undefined;
  if (
    (!fe || fe === 'auto') &&
    (!be || be === 'auto') &&
    (!db || db === 'auto') &&
    (!ui || ui === 'auto') &&
    (!css || css === 'auto')
  ) {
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

/**
 * Dynamically resolves frontend framework, backend framework, database, and framework-tailored
 * modular architecture boundaries from explicit user preferences or natural-language requirement cues.
 */
export function resolveFrameworkPlan(params: {
  requirement: string;
  targetType: TargetType;
  preferences?: StackPreferences | null;
}): ResolvedFrameworkPlan {
  const { requirement, targetType, preferences } = params;
  const lower = requirement.toLowerCase();

  const findFe = (id: Exclude<FrontendFrameworkId, 'auto'>) =>
    FRONTEND_FRAMEWORKS.find((f) => f.id === id) ?? FRONTEND_FRAMEWORKS[0]!;
  const findBe = (id: Exclude<BackendFrameworkId, 'auto'>) =>
    BACKEND_FRAMEWORKS.find((b) => b.id === id) ?? BACKEND_FRAMEWORKS[1]!;
  const findDb = (id: Exclude<DatabaseChoiceId, 'auto'>) =>
    DATABASE_CHOICES.find((d) => d.id === id) ?? DATABASE_CHOICES[1]!;
  const findUi = (id: Exclude<UiLibraryId, 'auto'>) =>
    UI_LIBRARIES.find((u) => u.id === id) ?? UI_LIBRARIES[0]!;
  const findCss = (id: Exclude<CssLibraryId, 'auto'>) =>
    CSS_LIBRARIES.find((c) => c.id === id) ?? CSS_LIBRARIES[0]!;

  // 1. Frontend framework
  let feId: Exclude<FrontendFrameworkId, 'auto'>;
  let feInferred = true;
  if (preferences?.frontendFramework && preferences.frontendFramework !== 'auto') {
    feId = preferences.frontendFramework;
    feInferred = false;
  } else if (targetType === 'api') {
    feId = 'none';
  } else if (targetType === 'mobile') {
    if (/uni-?app|uniapp/i.test(lower)) {
      feId = 'uniapp-miniprogram';
    } else if (/小程序|\btaro\b|\bwxml\b|\bwxss\b|mini[\s-]?program/i.test(lower)) {
      feId = 'taro-miniprogram';
    } else if (/\bflutter\b|\bdart\b/i.test(lower)) {
      feId = 'flutter-mobile';
    } else if (/原生\s*ios|\bswiftui\b|\buikit\b|ios\s*原生|iphone\s*原生/i.test(lower)) {
      feId = 'ios-swiftui';
    } else if (/原生\s*android|安卓原生|jetpack\s*compose|android\s*原生|\bkotlin\s+app\b/i.test(lower)) {
      feId = 'android-compose';
    } else {
      feId = 'expo-rn';
    }
  } else {
    const mobileOnlyIds = new Set([
      'none',
      'expo-rn',
      'taro-miniprogram',
      'uniapp-miniprogram',
      'flutter-mobile',
      'ios-swiftui',
      'android-compose',
    ]);
    const matchedFe = FRONTEND_FRAMEWORKS.find(
      (f) => !mobileOnlyIds.has(f.id) && f.keywords?.test(lower)
    );
    feId = matchedFe ? matchedFe.id : 'vanilla-esm';
  }

  // 2. Backend framework
  let beId: Exclude<BackendFrameworkId, 'auto'>;
  let beInferred = true;
  if (preferences?.backendFramework && preferences.backendFramework !== 'auto') {
    beId = preferences.backendFramework;
    beInferred = false;
  } else {
    const matchedBe = BACKEND_FRAMEWORKS.find((b) => b.keywords?.test(lower));
    beId = matchedBe ? matchedBe.id : 'node-native';
  }

  // 3. Database
  let dbId: Exclude<DatabaseChoiceId, 'auto'>;
  let dbInferred = true;
  if (preferences?.database && preferences.database !== 'auto') {
    dbId = preferences.database;
    dbInferred = false;
  } else if (beId === 'static-mock') {
    dbId = 'none-mock';
  } else if (/postgres|postgresql|\bpg\b|supabase/i.test(lower)) {
    dbId = 'postgresql';
  } else {
    dbId = 'sqlite';
  }

  // 4. UI Component & Icon Library (dynamically enabled, switched, or opted-out)
  let uiId: Exclude<UiLibraryId, 'auto'>;
  let uiInferred = true;
  if (preferences?.uiLibrary && preferences.uiLibrary !== 'auto') {
    uiId = preferences.uiLibrary;
    uiInferred = false;
  } else if (
    feId === 'none' ||
    feId === 'expo-rn' ||
    feId === 'taro-miniprogram' ||
    feId === 'uniapp-miniprogram' ||
    feId === 'flutter-mobile' ||
    feId === 'ios-swiftui' ||
    feId === 'android-compose'
  ) {
    uiId = 'none';
  } else {
    const matchedUi = UI_LIBRARIES.find((u) => u.keywords?.test(lower));
    if (matchedUi) {
      uiId = matchedUi.id;
    } else if (feId === 'vue3-vite') {
      uiId = 'shadcn-vue';
    } else if (feId === 'react-vite' || feId === 'nextjs-app') {
      uiId = 'shadcn-ui';
    } else if (/官网|品牌|展示|landing|showcase|crypto|web3|ai\s*产品/i.test(lower)) {
      uiId = 'magic-aceternity';
    } else {
      uiId = 'forgeflow-ui';
    }
  }

  // 5. CSS Styling Library (dynamically matched to framework & build model)
  let cssId: Exclude<CssLibraryId, 'auto'>;
  let cssInferred = true;
  if (preferences?.cssLibrary && preferences.cssLibrary !== 'auto') {
    cssId = preferences.cssLibrary;
    cssInferred = false;
  } else {
    const matchedCss = CSS_LIBRARIES.find((c) => c.keywords?.test(lower));
    if (matchedCss) {
      cssId = matchedCss.id;
    } else if (uiId === 'daisyui') {
      cssId = 'daisyui-tailwind';
    } else if (
      feId === 'react-vite' ||
      feId === 'nextjs-app' ||
      feId === 'vue3-vite' ||
      feId === 'astro-islands' ||
      feId === 'svelte-kit'
    ) {
      cssId = 'tailwindcss';
    } else if (/文档站|技术博客|极客工具|markdown\s*阅读/i.test(lower)) {
      cssId = 'pico-classless';
    } else {
      cssId = 'open-props-tokens';
    }
  }

  const frontend = findFe(feId);
  const backend = findBe(beId);
  const database = findDb(dbId);
  const uiLibrary = findUi(uiId);
  const cssLibrary = findCss(cssId);
  const usesBuiltinUiKit = feId !== 'none' && feId !== 'expo-rn' && uiLibrary.usesBuiltinUiKit;
  const isStaticMockOnly = backend.id === 'static-mock';

  const terminalFormFactor = inferTerminalFormFactor({
    requirement,
    targetType,
    frontendFramework: frontend.id,
  });
  const terminalProfile = getTerminalProfileSpec(terminalFormFactor);

  const sandboxCompatibilityNote =
    frontend.id === 'vanilla-esm' && (backend.id === 'node-native' || backend.id === 'static-mock')
      ? 'Zero-dependency runtime aligns natively with the pre-scaffolded sandbox scripts (`typecheck`, `test`, `build`, `e2e`, `healthcheck`).'
      : 'Align architecture & module layout to the selected stack while keeping `package.json` verification scripts (`typecheck`, `test`, `build`, `e2e`, `healthcheck`) executable and green inside the workspace sandbox (if external package installation is unavailable in an offline sandbox, keep adapters clean and runnable with local/Node 22 primitives rather than failing on missing registry access).';

  const promptBlock = [
    `Dynamic Framework, Terminal Form-Factor, CSS/UI Library & Modular Architecture Plan:`,
    `- Target Terminal: ${terminalProfile.label} (${terminalProfile.shortBadge})`,
    `- Frontend: ${frontend.name} (${feInferred ? 'auto-matched' : 'user-selected'})`,
    `- CSS Styling Library: ${cssLibrary.name} [${cssLibrary.githubRepo}] (${cssInferred ? 'auto-matched' : 'user-selected'})`,
    `- CSS Library Guideline: ${cssLibrary.stylingGuideline}`,
    `- UI Component & Icon Library: ${uiLibrary.name} (${uiInferred ? 'auto-matched' : 'user-selected'})`,
    `- UI Library Guideline: ${uiLibrary.componentGuideline}`,
    `- Backend: ${backend.name} (${beInferred ? 'auto-matched' : 'user-selected'})`,
    `- Database: ${database.name} (${dbInferred ? 'auto-matched' : 'user-selected'})`,
    `- Frontend Modular Split: ${frontend.moduleLayout}`,
    `- Frontend Abstraction Rule: ${frontend.abstractionRule}`,
    `- Backend Modular Split: ${backend.moduleLayout}`,
    `- Backend Abstraction Rule: ${backend.abstractionRule}`,
    `- DB & Table Standards: snake_case tables/columns, mandatory id/created_at/updated_at (+ version/deleted_at where needed), integer cents or DECIMAL (NEVER FLOAT/DOUBLE) for money, UTC timestamps, composite indexes + cursor/keyset pagination (zero N+1 / zero SELECT *), forward-compatible migrations inside ACID transactions.`,
    `- Maintainability & Robustness Invariants: Strictly separate Domain (pure rules/calculations) -> Service/State (use-case orchestration) -> Adapter (HTTP/DB/Mock/Storage) -> UI Components (<=300 lines/file, <=60 lines/fn, zero circular dependencies, explicit error boundaries). ${sandboxCompatibilityNote}`,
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
    frontend,
    backend,
    database,
    uiLibrary,
    cssLibrary,
    terminalFormFactor,
    terminalProfile,
    usesBuiltinUiKit,
    isStaticMockOnly,
    inferred: {
      frontend: feInferred,
      backend: beInferred,
      database: dbInferred,
      uiLibrary: uiInferred,
      cssLibrary: cssInferred,
    },
    promptBlock,
    charterBlock,
  };
}
