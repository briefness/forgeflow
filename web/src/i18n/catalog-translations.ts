import { isEn } from './index.js';

export interface StackEntryEn {
  name: string;
  shortName: string;
  tagline: string;
  moduleLayout?: string;
}

const FRONTEND_STACK_EN: Readonly<Record<string, StackEntryEn>> = {
  'vanilla-esm': {
    shortName: 'Native ESM',
    name: 'Native ES Modules + CSS Tokens (Zero-Build)',
    tagline: 'Zero bundler overhead, instant boot, built-in 120fps motion & WebGL engine',
    moduleLayout: '`public/domain/*.js` (business rules), `public/adapters/*.js` (API/Mock/Storage), `public/state/*.js` (state machine), `public/ui/*.js` (views <=300L)',
  },
  'vue3-vite': {
    shortName: 'Vue 3',
    name: 'Vue 3 (<script setup>) + TypeScript + Vite + Tailwind',
    tagline: 'Reactive Composition API, cohesive composables, and clean component boundaries',
    moduleLayout: '`src/domain/`, `src/services/`, `src/composables/`, `src/components/`, `src/views/`',
  },
  'react-vite': {
    shortName: 'React + Vite',
    name: 'React 19 + TypeScript + Vite + Tailwind',
    tagline: 'Declarative component tree, custom hooks abstraction, and rich ecosystem',
    moduleLayout: '`src/domain/`, `src/adapters/`, `src/hooks/`, `src/components/`, `src/features/`',
  },
  'nextjs-app': {
    shortName: 'Next.js',
    name: 'Next.js App Router + TypeScript + Tailwind',
    tagline: 'Full-stack SSR/RSC fast first paint and SEO-friendly architecture',
    moduleLayout: '`app/`, `src/domain/`, `src/server/`, `src/components/`, `src/lib/`',
  },
  'astro-islands': {
    shortName: 'Astro',
    name: 'Astro Islands + TypeScript + Tailwind',
    tagline: 'Zero-JS default first-load speed with on-demand hydrated interactive islands',
    moduleLayout: '`src/layouts/`, `src/sections/`, `src/islands/`, `src/data/`, `src/styles/`',
  },
  'svelte-kit': {
    shortName: 'SvelteKit',
    name: 'Svelte 5 (Runes) + SvelteKit + TypeScript',
    tagline: 'Compile-time fine-grained reactivity, tiny runtime, and smooth transitions',
    moduleLayout: '`src/lib/domain/`, `src/lib/stores/`, `src/lib/components/`, `src/routes/`',
  },
  'expo-rn': {
    shortName: 'Expo RN',
    name: 'Expo (React Native) + TypeScript',
    tagline: 'Cross-platform iOS / Android native experience with unified gesture navigation',
    moduleLayout: '`app/src/domain/`, `app/src/api-client.ts`, `app/src/state.ts`, `app/src/components/`, `app/src/screens/`',
  },
  'capacitor-hybrid': {
    shortName: 'Capacitor Hybrid',
    name: 'Capacitor Hybrid (WebView App)',
    tagline: 'Native WebView container with allowlisted JSBridge and safe-area adaptation',
    moduleLayout: '`capacitor.config.ts`, `src/bridge/native-bridge.ts`, `src/domain/`, `src/ui/`',
  },
  'electron-desktop': {
    shortName: 'Electron Desktop',
    name: 'Electron + TypeScript Desktop Client',
    tagline: 'Cross-platform macOS / Windows desktop app with isolated sandbox IPC',
    moduleLayout: '`electron/main.ts`, `electron/preload.ts`, `src/domain/`, `src/renderer/`',
  },
  'tauri-desktop': {
    shortName: 'Tauri Desktop',
    name: 'Tauri v2 (Rust + Web) Lightweight Desktop',
    tagline: 'Tiny binary footprint, native Rust core, and least-privilege capabilities',
    moduleLayout: '`src-tauri/tauri.conf.json`, `src-tauri/capabilities/`, `src-tauri/src/`, `src/`',
  },
  'taro-miniprogram': {
    shortName: 'Taro Mini-App',
    name: 'Taro 4 (React/TS) Mini-Program (WeChat / Alipay / Douyin)',
    tagline: '<=2MB main-package split governance, capsule avoidance, and diff setData',
    moduleLayout: '`src/app.config.ts` (main + `subPackages` + `tabBar`), `src/domain/`, `src/adapters/wx-request.ts`, `src/pages/`, `src/subpackages/`, `src/components/`',
  },
  'uniapp-miniprogram': {
    shortName: 'UniApp Mini-App',
    name: 'UniApp (Vue 3 + TS) Multi-Target Mini-Program & H5',
    tagline: 'Single Vue 3 <script setup> codebase compiling to WeChat Mini-Program, H5, and App',
    moduleLayout: '`src/pages.json` (routes & `subPackages`), `src/domain/`, `src/services/request.ts`, `src/stores/`, `src/pages/`, `src/components/`',
  },
  'flutter-mobile': {
    shortName: 'Flutter',
    name: 'Flutter (Dart) Cross-Platform Native App',
    tagline: 'Impeller/Skia 120fps rendering, Clean Architecture, and typed state',
    moduleLayout: '`lib/domain/`, `lib/data/`, `lib/presentation/`',
  },
  'ios-swiftui': {
    shortName: 'Native iOS',
    name: 'Native iOS (SwiftUI + Swift Concurrency)',
    tagline: 'Apple HIG compliance, @MainActor concurrency safety, and Keychain encryption',
    moduleLayout: '`Sources/Domain/`, `Sources/Data/` (URLSession + Keychain), `Sources/Presentation/` (MVVM `@Observable` + SwiftUI Views)',
  },
  'android-compose': {
    shortName: 'Native Android',
    name: 'Native Android (Kotlin + Jetpack Compose · Material 3)',
    tagline: 'Material 3 design, unidirectional StateFlow, and Room + Keystore storage',
    moduleLayout: '`app/src/main/java/.../domain/`, `data/` (Room + EncryptedSharedPreferences), `ui/` (Compose + ViewModel StateFlow)',
  },
  none: {
    shortName: 'Headless / API',
    name: 'Headless (Pure API / Backend Service)',
    tagline: 'Focused on API contracts, data consistency, and high-concurrency throughput',
    moduleLayout: 'No frontend directory; layered server modules and OpenAPI contracts',
  },
};

const BACKEND_STACK_EN: Readonly<Record<string, StackEntryEn>> = {
  'static-mock': {
    shortName: 'Client Mock',
    name: 'Client-Side Mock Repository (No Backend Server)',
    tagline: 'Client repository abstraction + local persistence with zero server ops',
    moduleLayout: '`public/mocks/`, `public/adapters/mock-*-repository.js`, `public/state/`',
  },
  'node-native': {
    shortName: 'Node Native',
    name: 'Node.js 22 Native HTTP + node:sqlite (Zero-Dep)',
    tagline: 'Zero framework CVEs, built-in SQLite WAL, fastest cold start & sandbox stability',
    moduleLayout: '`src/domain/`, `src/repositories/`, `src/cache.mjs` & `src/resilience.mjs`, `src/routes/`, `src/server.mjs`',
  },
  'hono-ts': {
    shortName: 'Hono',
    name: 'Hono + TypeScript + Zod',
    tagline: 'Ultra-light Web Standard router with end-to-end type inference and edge support',
    moduleLayout: '`src/domain/`, `src/services/`, `src/repositories/`, `src/routes/*.ts`, `src/middleware/`',
  },
  'fastify-ts': {
    shortName: 'Fastify',
    name: 'Fastify + TypeScript + JSON Schema',
    tagline: 'High-throughput plugin architecture, schema serialization, and structured logs',
    moduleLayout: '`src/plugins/`, `src/modules/<feature>/`, `src/shared/`',
  },
  'express-ts': {
    shortName: 'Express',
    name: 'Express + TypeScript',
    tagline: 'Mature middleware ecosystem with minimal onboarding friction',
    moduleLayout: '`src/routes/`, `src/controllers/`, `src/services/`, `src/repositories/`, `src/middleware/`',
  },
  'nestjs-ts': {
    shortName: 'NestJS',
    name: 'NestJS (TypeScript Modular DI)',
    tagline: 'Strict dependency injection, modular domain isolation, and enterprise maintainability',
    moduleLayout: '`src/modules/<domain>/` (module/controller/service/repository/dto), `src/common/`',
  },
  'python-fastapi': {
    shortName: 'FastAPI',
    name: 'Python 3.12 + FastAPI + Pydantic v2',
    tagline: 'Automatic OpenAPI docs, strict Pydantic validation, and native AI/data integration',
    moduleLayout: '`app/domain/`, `app/schemas/`, `app/repositories/`, `app/services/`, `app/api/routes/`, `app/core/`',
  },
  'rust-axum': {
    shortName: 'Rust (Axum)',
    name: 'Rust + Axum + SQLx + Tokio (Memory-Safe Ultra-Low-Latency)',
    tagline: 'Compile-time memory & concurrency safety, zero GC pauses, microsecond tail latency',
    moduleLayout: '`src/domain/` (NewType strong types & fixed-point math), `src/risk/`, `src/repository/` (SQLx), `src/handlers/`, `src/main.rs`',
  },
  'go-gin': {
    shortName: 'Go (Gin)',
    name: 'Go 1.23 + Gin / net/http (Clean Layout)',
    tagline: 'Minimal memory footprint, native goroutine concurrency, and single-binary delivery',
    moduleLayout: '`cmd/server/main.go`, `internal/domain/`, `internal/service/`, `internal/repository/`, `internal/handler/`, `internal/middleware/`',
  },
  'java-springboot': {
    shortName: 'Spring Boot',
    name: 'Java 21 + Spring Boot 3 (Clean Modular)',
    tagline: 'Financial-grade transactions, mature auditing, and enterprise distributed middleware ecosystem',
    moduleLayout: '`src/main/java/.../domain/`, `.../application/`, `.../infrastructure/`, `.../interfaces/`',
  },
};

const DATABASE_STACK_EN: Readonly<Record<string, StackEntryEn>> = {
  'none-mock': {
    shortName: 'No DB (Mock)',
    name: 'No DB (Client Mock / localStorage)',
    tagline: 'Client-side demo & static site with zero persistence overhead',
  },
  sqlite: {
    shortName: 'SQLite WAL',
    name: 'SQLite (WAL Embedded)',
    tagline: 'Single-node ACID transactions with zero external dependencies',
  },
  postgresql: {
    shortName: 'PostgreSQL',
    name: 'PostgreSQL (Production RDBMS)',
    tagline: 'Concurrent multi-node storage with composite indexes & JSONB',
  },
  mysql: {
    shortName: 'MySQL 8',
    name: 'MySQL 8 (InnoDB · Mainstream RDBMS)',
    tagline: 'Mature ecosystem with managed RDS and replication ready out of the box',
  },
};

const UI_LIBRARY_EN: Readonly<Record<string, StackEntryEn>> = {
  'forgeflow-ui': {
    shortName: 'Built-in UI Kit',
    name: 'Built-in ForgeFlow UI + Lucide Icons (Zero-Dep)',
    tagline: 'Inspired by shadcn/ui, Radix, Lucide & Sonner — 100% offline sandbox ready',
  },
  'shadcn-ui': {
    shortName: 'shadcn/ui',
    name: 'shadcn/ui + Radix Primitives + Tailwind + Lucide',
    tagline: 'Copy-owned source components (v0/Lovable standard), customizable & AI-friendly',
  },
  'shadcn-vue': {
    shortName: 'shadcn-vue',
    name: 'shadcn-vue + Reka UI (Radix Vue) + Tailwind + Lucide',
    tagline: 'Headless accessible Vue 3 primitives with transparent Tailwind component source',
  },
  'magic-aceternity': {
    shortName: 'Magic / Aceternity',
    name: 'Magic UI + Aceternity Motion Primitives + Lucide',
    tagline: 'Flagship landing Bento grids, beam borders, spotlight cards & micro-interactions',
  },
  'element-plus': {
    shortName: 'Element Plus',
    name: 'Element Plus (Vue 3 Enterprise UI Suite)',
    tagline: 'Mature Vue 3 enterprise suite for data tables, trees, pickers, and forms',
  },
  'naive-ui': {
    shortName: 'Naive UI',
    name: 'Naive UI (Vue 3 TypeScript UI Library)',
    tagline: 'Full TypeScript inference, refined light/dark themes, and virtualized lists',
  },
  'ant-design': {
    shortName: 'Ant Design',
    name: 'Ant Design 5 (React Enterprise Design System)',
    tagline: 'Design-token driven enterprise data tables, forms, and financial admin standard',
  },
  daisyui: {
    shortName: 'DaisyUI',
    name: 'DaisyUI + Tailwind CSS (Semantic Component Classes)',
    tagline: 'Pure CSS semantic classes (btn/card/drawer/modal) with zero extra JS runtime',
  },
  none: {
    shortName: 'No UI Kit',
    name: 'No UI Component Library (Custom Handcrafted CSS Tokens)',
    tagline: '100% bespoke typography and atomic styles without prebuilt component CSS',
  },
};

const CSS_LIBRARY_EN: Readonly<Record<string, StackEntryEn>> = {
  tailwindcss: {
    shortName: 'Tailwind v4',
    name: 'Tailwind CSS v4 (Utility-First + CSS-First @theme)',
    tagline: 'Modern frontend standard with zero runtime overhead and deep Vite/Next/Astro integration',
  },
  unocss: {
    shortName: 'UnoCSS',
    name: 'UnoCSS (Instant On-Demand Atomic CSS Engine)',
    tagline: 'Millisecond on-demand compilation with Tailwind presets, Attributify, and pure CSS icons',
  },
  'daisyui-tailwind': {
    shortName: 'Tailwind + DaisyUI',
    name: 'Tailwind CSS + DaisyUI (Semantic Classes + Multi-Theme)',
    tagline: 'Combines semantic btn/card/modal/drawer classes with Tailwind utilities and instant themes',
  },
  'open-props-tokens': {
    shortName: 'Open Props Tokens',
    name: 'Open Props + Built-in Semantic Utility CSS (Zero-Build)',
    tagline: 'Native CSS @layer + Open Props scale variables + built-in .ff-* utilities, zero bundler needed',
  },
  'css-modules': {
    shortName: 'CSS Modules',
    name: 'CSS Modules / Scoped CSS (Strict Local Scoping)',
    tagline: 'Build-time hashed class names to eliminate global style collisions and cascade leaks',
  },
  'pico-classless': {
    shortName: 'Pico CSS',
    name: 'Pico CSS (Minimal Semantic Classless Styling)',
    tagline: 'Ultra-light (~10KB) semantic HTML styling with built-in light/dark mode and clean forms',
  },
};

export function lookupStackEntryEn(
  opt: { id: string; usesBuiltinUiKit?: boolean; requiresBuild?: boolean; moduleLayout?: string },
  category?: 'fe' | 'be' | 'db' | 'ui' | 'css',
): StackEntryEn | undefined {
  if (category === 'ui' || 'usesBuiltinUiKit' in opt) return UI_LIBRARY_EN[opt.id];
  if (category === 'css' || 'requiresBuild' in opt) return CSS_LIBRARY_EN[opt.id];
  if (category === 'be') return BACKEND_STACK_EN[opt.id];
  if (category === 'db') return DATABASE_STACK_EN[opt.id];
  if (category === 'fe') return FRONTEND_STACK_EN[opt.id];
  return (
    FRONTEND_STACK_EN[opt.id]
    ?? BACKEND_STACK_EN[opt.id]
    ?? DATABASE_STACK_EN[opt.id]
    ?? UI_LIBRARY_EN[opt.id]
    ?? CSS_LIBRARY_EN[opt.id]
  );
}

const STYLE_FAMILY_EN: Readonly<Record<string, { name: string; shortName: string }>> = {
  'obsidian-web3-liquidity': { name: 'Obsidian Web3 & Liquidity Flagship', shortName: 'Obsidian Web3 Liquidity' },
  'linear-spatial-product': { name: 'Linear / Vercel / Resend Spatial Craft', shortName: 'Dark Spatial Product' },
  'stripe-atmospheric-fintech': { name: 'Stripe / Mercury Trust & Aurora', shortName: 'Atmospheric Light Fintech' },
  'apple-cinematic-hardware': { name: 'Apple / Teenage Engineering Showcase', shortName: 'Industrial Flagship Hardware' },
  'luxury-editorial-atelier': { name: 'Aesop / Monocle / Aman Editorial', shortName: 'Luxury Editorial Atelier' },
  'playful-tactile-consumer': { name: 'Clay & Tactile Consumer', shortName: 'Tactile Consumer App' },
  'neo-brutalist-creative': { name: 'Neo-Brutalist Creative Studio', shortName: 'Neo-Brutalist Studio' },
  'calm-saas-workbench': { name: 'Notion / Linear / Attio Workbench', shortName: 'Modern SaaS Workbench' },
  'swiss-precision-terminal': { name: 'Swiss ERP / FinOps / Medical Console', shortName: 'Swiss Precision Terminal' },
};

const ICON_STYLE_EN: Readonly<Record<string, string>> = {
  lucide: 'Lucide Icons (24x24 Uniform Linear Icons)',
  phosphor: 'Phosphor Icons (6-Weight Editorial & Duotone Icons)',
  tabler: 'Tabler Icons (6,500+ Enterprise Dashboard Icons)',
  heroicons: 'Heroicons (Tailwind Labs Outline & Solid Icons)',
  'simple-icons-iconify': 'Simple Icons + Iconify (Brand Marks & 200k+ Icon Engine)',
};

const INTERACTION_PATTERN_EN: Readonly<Record<string, { shortLabel: string; name: string }>> = {
  'linear-cmdk-keyboard': { shortLabel: 'CMDK', name: 'Linear CMDK Command Palette & Keyboard-First Navigation' },
  'sonner-optimistic-undo': { shortLabel: 'Sonner', name: 'Sonner Optimistic Updates & Undo Micro-Feedback' },
  'vaul-progressive-disclosure': { shortLabel: 'Vaul', name: 'Vaul Progressive Disclosure Drawers & Accordions' },
  'stripe-direct-manipulation': { shortLabel: 'Stripe', name: 'Stripe / OKX Direct Manipulation & Live Feedback' },
  'radix-accessible-continuity': { shortLabel: 'Radix', name: 'Radix / Reka UI Accessible State Continuity' },
};

const DESIGN_CANDIDATE_EN: Readonly<Record<string, { name: string; tagline: string }>> = {
  'obsidian-spatial': {
    name: 'Obsidian Spatial Flagship',
    tagline: 'Deep obsidian glass · 1px specular ridge · Electric cyan-emerald · 3D stage & Bento matrix',
  },
  'atmospheric-fintech': {
    name: 'Atmospheric Brand · Fintech',
    tagline: 'Alabaster light with deep slate islands · Aurora shader · Multi-layer optical shadows',
  },
  'swiss-precision': {
    name: 'Swiss Precision',
    tagline: 'Cool white canvas · 1px hairline grid · Restrained forest teal accent · Zero heavy shadows',
  },
  'editorial-paper': {
    name: 'Editorial Paper',
    tagline: 'Warm archival paper · Serif headings · Terracotta accents · Generous breathing whitespace',
  },
  'technical-noir': {
    name: 'Technical Noir',
    tagline: 'Deep charcoal canvas · Hairline borders · Emerald status beacons · CLI precision feel',
  },
  'organic-craft': {
    name: 'Organic Craft',
    tagline: 'Oatmeal cream · Deep olive · Warm caramel orange · Asymmetric gallery rhythm',
  },
  'calm-utility': {
    name: 'Calm Utility',
    tagline: 'Warm neutral canvas · Deep slate-blue accent · Clear task flow · Zero visual noise',
  },
  'neo-brutalist-studio': {
    name: 'Neo-Brutalist Studio',
    tagline: 'Off-white canvas · 2px ink borders · Hard offset shadows · High-contrast crimson accent',
  },
};

const TOPOLOGY_EN: Readonly<Record<string, { shortLabel: string; name: string }>> = {
  'scrollytelling-showcase': { shortLabel: 'Showcase', name: 'Narrative Showcase' },
  kanban: { shortLabel: 'Kanban', name: 'Kanban Board' },
  timeline: { shortLabel: 'Timeline', name: 'Chrono Timeline' },
  'catalog-gallery': { shortLabel: 'Gallery', name: 'Curated Gallery' },
  'reader-split': { shortLabel: 'Reader', name: 'Reader Workbench' },
  'data-ledger': { shortLabel: 'Ledger', name: 'Precision Ledger' },
};

const MOTION_PRESET_EN: Readonly<Record<string, { shortLabel: string; name: string }>> = {
  'crisp-snappy': { shortLabel: 'Crisp Snappy', name: 'Crisp Snappy Motion' },
  'fluid-spring': { shortLabel: 'Fluid Spring', name: 'Fluid Spring Micro-Motion' },
  'editorial-calm': { shortLabel: 'Editorial Calm', name: 'Editorial Calm Motion' },
  'minimal-instant': { shortLabel: 'Minimal Instant', name: 'Minimal Instant Motion' },
};

const AESTHETIC_ELEMENT_EN: Readonly<Record<string, string>> = {
  'tabular-hairline-grid': 'Swiss 1px Hairline Data Grid',
  'editorial-reading-rhythm': 'Editorial Reading Rhythm',
  'tactile-press-controls': 'Tactile Press Controls',
  'staggered-list-reveal': 'Staggered List Reveal',
  'calm-shimmer-skeleton': 'Calm Shimmer Skeleton',
  'status-beacon-badges': 'Precision Status Beacons',
  'asymmetric-bento-focus': 'Asymmetric Bento Focus',
  'offset-hard-frame': 'Neo-Brutalist Hard Frame',
};

export function translateStyleFamily(family: { id: string; name: string; shortName: string }): { name: string; shortName: string } {
  if (!isEn.value) return { name: family.name, shortName: family.shortName };
  return STYLE_FAMILY_EN[family.id] ?? { name: family.name, shortName: family.shortName };
}

export function translateIconStyle(icon: { id: string; name: string }): { name: string } {
  if (!isEn.value) return { name: icon.name };
  return { name: ICON_STYLE_EN[icon.id] ?? icon.name };
}

export function translateInteractionPattern(ux: { id: string; name: string }): { shortLabel: string; name: string } {
  if (!isEn.value) return { shortLabel: ux.name.split(' ')[0] ?? ux.name, name: ux.name };
  return INTERACTION_PATTERN_EN[ux.id] ?? { shortLabel: ux.name.split(' ')[0] ?? ux.name, name: ux.name };
}

export function translateDesignCandidate(cand: { id: string; name: string; tagline: string }): { name: string; tagline: string } {
  if (!isEn.value) return { name: cand.name, tagline: cand.tagline };
  return DESIGN_CANDIDATE_EN[cand.id] ?? { name: cand.name, tagline: cand.tagline };
}

export function translateTopology(tp: { id: string; name: string }): { shortLabel: string; name: string } {
  if (!isEn.value) return { shortLabel: tp.name.split(' ')[0] ?? tp.name, name: tp.name };
  return TOPOLOGY_EN[tp.id] ?? { shortLabel: tp.name.split(' ')[0] ?? tp.name, name: tp.name };
}

export function translateMotionPreset(mp: { id: string; name: string }): { shortLabel: string; name: string } {
  if (!isEn.value) return { shortLabel: mp.name.split(' ')[0] ?? mp.name, name: mp.name };
  return MOTION_PRESET_EN[mp.id] ?? { shortLabel: mp.name.split(' ')[0] ?? mp.name, name: mp.name };
}

export function translateAestheticElement(el: { id: string; name: string }): { name: string } {
  if (!isEn.value) return { name: el.name };
  return { name: AESTHETIC_ELEMENT_EN[el.id] ?? el.name };
}

const PERF_NOTE_EN: Readonly<Record<string, { excellent: string; good: string; warn: string }>> = {
  'cold-start': {
    excellent: 'Fast service boot and first-byte responsiveness',
    good: 'Normal cold-start profile with minor variance',
    warn: 'High cold-start or TTFB — inspect synchronous initialization',
  },
  'concurrency-tail': {
    excellent: 'Steady throughput under load with zero hot-key contention',
    good: 'Within SLA with minor tail-latency variance',
    warn: 'Elevated concurrency latency, tail spikes, or hot-key errors',
  },
  'overload-recovery': {
    excellent: 'Zero errors under burst load with millisecond recovery',
    good: 'Baseline backpressure and recovery checks passed',
    warn: 'Slow post-overload recovery or unexpected error rate',
  },
  'weaknet-offline-chaos': {
    excellent: 'Slow-3G, offline lock-safety, chaos disconnects, and idempotency all passed',
    good: 'Tolerates weak-network jitter with slight latency increase',
    warn: 'Failures or UI stall risks under weak-network, offline, or chaos probes',
  },
  'memory-soak': {
    excellent: 'Stable resident memory across load test with no leak slope',
    good: 'Minor memory growth within normal V8/GC range',
    warn: 'Noticeable RSS growth after load — check retained buffers or closures',
  },
  'terminal-render-live': {
    excellent: 'First paint, DOM/bundle budgets, compositor motion, and live probes healthy',
    good: 'Render and live probes meet budget with room to trim',
    warn: 'Suboptimal first paint, bundle size, or live watchdog signal',
  },
};

export function translatePerfFactorTelemetry<T extends { id: string; label: string; score: number; metricSummary: string; note: string }>(
  factor: T,
  translatedLabel: string,
): T {
  if (!isEn.value) return factor;
  const notePack = PERF_NOTE_EN[factor.id];
  const note = notePack
    ? (factor.score >= 95 ? notePack.excellent : factor.score >= 82 ? notePack.good : notePack.warn)
    : factor.note;
  const metricSummary = factor.metricSummary
    .replace(/冷启\s*/g, 'Boot ')
    .replace(/未采样/g, 'Not sampled')
    .replace(/无\s*HTTP\s*压测/g, 'No HTTP stress test')
    .replace(/错率\s*/g, 'Err ')
    .replace(/恢复\s*/g, 'Rec ')
    .replace(/未触发阶梯加压/g, 'No ramp test')
    .replace(/韧性项通过/g, 'resilience passed')
    .replace(/无弱网探针/g, 'No weak-net probes')
    .replace(/RSS\s*稳定\s*\(无增长\)/g, 'RSS stable (no growth)')
    .replace(/内存曲线通过/g, 'Memory curve OK')
    .replace(/包体\s*/g, 'Bundle ')
    .replace(/主包\s*/g, 'Main pkg ')
    .replace(/线上\s*/g, 'Live ')
    .replace(/已过基础预算/g, 'Base budget passed');
  return { ...factor, label: translatedLabel, metricSummary, note };
}

export function translatePerfDeductionNote(note: string): string {
  if (!isEn.value || !note) return note;
  const rules: readonly [RegExp, string][] = [
    [/^冷启动偏慢\s*\(([^)]+)\)$/, 'Slow cold start ($1)'],
    [/^首字节\s*TTFB\s*偏高\s*\(([^)]+)\)$/, 'High TTFB ($1)'],
    [/^并发\s*P95\s*延迟较高\s*\(([^)]+)\)$/, 'High concurrency P95 ($1)'],
    [/^尾延迟抖动显著\s*\(([^)]+)\)$/, 'Tail latency jitter ($1)'],
    [/^热点\s*Key\s*争用错误\s*(\d+)\s*次$/, '$1 hot-key contention error(s)'],
    [/^吞吐量偏低\s*\(([^)]+)\)$/, 'Low throughput ($1)'],
    [/^压测错误率\s*(.+)$/, 'Stress error rate $1'],
    [/^过载后恢复偏慢\s*\(([^)]+)\)$/, 'Slow overload recovery ($1)'],
    [/^弱网高延迟下交互响应偏慢\s*\(([^)]+)\)$/, 'Slow interaction under weak network ($1)'],
    [/^弱网\/离线\/混沌韧性\s*(\d+)\s*项未通过$/, '$1 weak-net/offline/chaos check(s) failed'],
    [/^RSS\s*内存增长明显\s*\(([^)]+)\)$/, 'Noticeable RSS growth ($1)'],
    [/^首屏渲染\s*FCP\s*偏慢\s*\(([^)]+)\)$/, 'Slow FCP ($1)'],
    [/^DOM\s*节点偏多\s*\(([^)]+)\)$/, 'High DOM node count ($1)'],
    [/^静态包体偏大\s*\(([^)]+)\)$/, 'Large static bundle ($1)'],
    [/^线上哨兵告警\s*\(连续失败\s*(\d+)\)$/, 'Watchdog alert ($1 consecutive fails)'],
    [/^线上探针延迟偏高\s*\(([^)]+)\)$/, 'High live probe latency ($1)'],
    [/^影子流量回放存在退化差异$/, 'Shadow replay regression detected'],
  ];
  for (const [re, rep] of rules) {
    if (re.test(note)) return note.replace(re, rep);
  }
  return note;
}

const EDITORIAL_RECIPE_EN: Readonly<Record<string, { shortName: string; name: string }>> = {
  'ssense-monochrome-gallery': {
    shortName: 'SSENSE Gallery',
    name: 'Cold-White Borderless Gallery (SSENSE Monochrome Gallery)',
  },
  'kinfolk-archival-editorial': {
    shortName: 'Kinfolk Editorial',
    name: 'Asymmetric Editorial Spread (Kinfolk Archival Editorial)',
  },
  'its-nice-that-zine-grid': {
    shortName: 'Zine Grid',
    name: "Creative Print Zine Grid (It's Nice That Zine Grid)",
  },
  'minimal-gallery-index': {
    shortName: 'Minimal Index',
    name: 'Minimal Catalog Index (Minimal Gallery Index)',
  },
  'fonts-in-use-typographic-poster': {
    shortName: 'Type Poster',
    name: 'High-Contrast Typographic Poster (Fonts In Use Poster)',
  },
  'precision-instrument-deck': {
    shortName: 'Instrument Deck',
    name: 'Precision Instrument Deck (Linear / Braun Grid)',
  },
};

const UX_FLOW_EN: Readonly<Record<string, { shortName: string; name: string }>> = {
  'mobile-search-filter-skeleton-empty': { shortName: 'Mobile Search Loop', name: 'Debounced Search + Skeleton + Empty Reset Flow' },
  'mobile-bottom-sheet-checkout': { shortName: 'Sheet Checkout', name: 'Bottom Sheet Confirm + Idempotent Order Flow' },
  'mobile-progressive-onboarding': { shortName: 'Guest Onboarding', name: 'Guest-First Screen + Progressive Auth Flow' },
  'mobile-tabbar-detail-continuity': { shortName: 'Tab Continuity', name: 'Sticky TabBar + Detail Continuity Flow' },
  'mobile-account-settings-safety': { shortName: 'Account Safety', name: 'Account Settings + Privacy + Deletion Flow' },
  'web-master-detail-drawer': { shortName: 'Master-Detail', name: 'Master-Detail Slide-Over Drawer Review Flow' },
  'web-url-synced-faceted-filter': { shortName: 'URL Filter', name: 'URL-Synced Faceted Filter + FLIP Continuity' },
  'web-optimistic-mutation-undo': { shortName: 'Optimistic Undo', name: 'Optimistic Update + Undo Toast Feedback Flow' },
  'web-kpi-drilldown-ledger': { shortName: 'KPI Drilldown', name: 'KPI Drilldown + Tabular Precision Ledger Flow' },
  'web-editorial-chapter-discovery': { shortName: 'Chapter Story', name: 'Chapter Discovery + Hover Preview + Stage Sync' },
};

export function translateEditorialRecipe(recipe: { id: string; name: string; shortName: string }): { shortName: string; name: string } {
  if (!isEn.value) return { shortName: recipe.shortName, name: recipe.name };
  return EDITORIAL_RECIPE_EN[recipe.id] ?? { shortName: recipe.shortName, name: recipe.name };
}

export function translateUxFlow(flow: { id: string; name: string; shortName: string }): { shortName: string; name: string } {
  if (!isEn.value) return { shortName: flow.shortName, name: flow.name };
  return UX_FLOW_EN[flow.id] ?? { shortName: flow.shortName, name: flow.name };
}

const ARCHITECTURE_PATTERN_EN: Readonly<Record<string, { shortName: string; name: string; tagline: string; coreInvariants: string }>> = {
  'financial-zero-trust-ledger': {
    shortName: 'Zero-Trust Ledger',
    name: 'Zero-Trust Financial Double-Entry Ledger Architecture',
    tagline: 'Immutable double-entry journal, fixed-point precision, idempotency, isolated quote/trade lanes & tamper-evident audit chain',
    coreInvariants: 'Append-only double-entry ledger (never overwrite balances) · Fixed-point integer/DECIMAL money (zero floats) · Idempotency-Key + optimistic locking · Pre-trade risk & isolated market/order lanes · T+0 reconciliation & hash-chained audit logs',
  },
  'high-concurrency-edge-cqrs': {
    shortName: 'High-Concurrency CQRS',
    name: 'High-Concurrency CQRS & Singleflight Cache Architecture',
    tagline: 'Lean transactional write path paired with multi-tier cache, cursor pagination & backpressure resilience',
    coreInvariants: 'Read/write separation + Singleflight + TTL jitter · Composite indexes + cursor pagination (zero N+1 / SELECT *) · Transactional Outbox + idempotent consumers + DLQ · Token-bucket rate limits & graceful circuit breakers',
  },
  'privacy-hardened-rbac': {
    shortName: 'Privacy RBAC',
    name: 'Privacy-Hardened Multi-Tenant RBAC Defense-in-Depth Architecture',
    tagline: 'Field-level AES-256-GCM encryption, blind-index lookup, anti-IDOR ownership checks & hash-chained audit trail',
    coreInvariants: 'Application-layer AES-256-GCM PII encryption + HMAC blind index · Strict RBAC & tenant/owner anti-IDOR checks · Hash-chained audit logs · Least-privilege responses & secret-redacted logs',
  },
  'zero-surface-static-edge': {
    shortName: 'Zero-Surface Static',
    name: 'Zero-Backend-Surface Static Edge Architecture',
    tagline: 'Zero server runtime, zero DB exposure, top Core Web Vitals & strict offline CSP baseline',
    coreInvariants: 'Zero server attack surface & zero DB exposure · Zero external CDN dependencies & strict CSP · Repository-abstracted client data · Minimal JS bundle & GPU-composited motion',
  },
  'hardened-modular-monolith': {
    shortName: 'Hardened Monolith',
    name: 'Security-Hardened Modular Monolith (Ports & Adapters)',
    tagline: 'Acyclic hexagonal layering with built-in hardening, Singleflight cache, idempotency & low ops overhead',
    coreInvariants: 'Unidirectional UI/Routes -> Services -> Domain <- Adapters · 100% parameterized SQL + WAL ACID transactions · Unified error boundaries, rate limits, body caps & security headers · Bounded LRU cache & ETag/304',
  },
};

const ADVISORY_EN: Readonly<Record<string, { title: string; detail: string; recommendedLabel?: string }>> = {
  ELECTRON_HEAVY_FOOTPRINT: {
    title: 'Electron has higher memory footprint & attack surface',
    detail: 'Without heavy Node native addons, prefer Tauri v2 (Rust) for S-tier capability isolation and smaller binaries.',
    recommendedLabel: 'Upgrade to Tauri v2 (Rust)',
  },
  HYBRID_WEBVIEW_FINANCE_RISK: {
    title: 'Avoid WebView hybrid shells for finance or high-sensitivity apps',
    detail: 'JSBridge increases hook/debug surface and trails native/AOT frame pacing. Prefer Flutter or native iOS/Android.',
    recommendedLabel: 'Upgrade to Flutter',
  },
  EXPRESS_WEAK_DEFAULTS: {
    title: 'Express lacks built-in strict schema validation & modern defaults',
    detail: 'For new projects, prefer Hono + Zod or Go/Rust for stronger input boundaries and throughput.',
  },
  SQLITE_HIGH_CONCURRENCY_LIMIT: {
    title: 'Avoid SQLite as the production primary DB for finance/high concurrency',
    detail: 'Single-writer locking cannot scale across multi-node ledger writes; prefer PostgreSQL (SQLite remains fine for local sandboxes).',
    recommendedLabel: 'Upgrade to PostgreSQL',
  },
  STATIC_MOCK_FINANCE_LIMIT: {
    title: 'Client-side Mock cannot back real trading or fund settlement',
    detail: 'Real financial flows require server-side double-entry ledgers, idempotency & DB transactions. Safe to ignore for UI demos.',
    recommendedLabel: 'Upgrade to Go + PostgreSQL',
  },
  OUT_OF_WHITELIST_STACK: {
    title: 'Specialized stack detected outside the verified whitelist',
    detail: 'Pause to confirm the target architecture with a human before assembling unverified toolchain dependencies.',
  },
};

const RATIONALE_EN: ReadonlyArray<[RegExp, string]> = [
  [/非托管钱包\/端侧私钥/, 'Non-custodial wallet / local private keys detected — upgrading to Flutter/Native UI + Native Security + Rust FFI zeroization core'],
  [/AI \/ RAG \/ 数据管道/, 'AI / RAG / data pipeline detected — prioritizing FastAPI + Pydantic v2 + PostgreSQL (pgvector-ready)'],
  [/重音视频剪辑\/FFmpeg/, 'Heavy media editing / FFmpeg detected — selecting Electron for rendering consistency and native Node ecosystem'],
  [/撮合\/超低延迟/, 'Ultra-low-latency / matching engine detected — prioritizing zero-GC Rust (Axum) + PostgreSQL + zero-trust ledger'],
  [/金融\/交易\/支付/, 'Finance / trading / payment domain detected — prioritizing strongly typed concurrent backend + PostgreSQL + double-entry ledger'],
  [/高并发\/网关\/多租户/, 'High-concurrency / gateway / multi-tenant cues detected — prioritizing Go/Hono + PostgreSQL + CQRS separation'],
  [/隐私\/医疗\/RBAC/, 'Privacy / medical / RBAC cues detected — prioritizing strict schema boundaries & defense-in-depth encryption'],
  [/纯前端展示意图/, 'Static showcase intent detected — selecting zero-backend-surface edge architecture'],
  [/默认选用 Tauri v2/, 'Security & performance first for desktop — defaulting to Tauri v2 (Rust) over Electron'],
  [/文档\/博客(?:\/强 SEO )?(?:内容)?站/, 'Docs / blog / SEO site detected — defaulting to Astro Islands zero-JS delivery'],
];

export function translateArchitecturePattern(pattern: { id: string; name: string; shortName: string; tagline: string; coreInvariants: string }) {
  if (!isEn.value) return pattern;
  return ARCHITECTURE_PATTERN_EN[pattern.id] ?? pattern;
}

export function translateStackAdvisory(adv: { code: string; title: string; detail: string; recommendedLabel?: string }) {
  if (!isEn.value) return adv;
  const hit = ADVISORY_EN[adv.code];
  if (!hit) return adv;
  const recommendedLabel = hit.recommendedLabel
    ?? (adv.recommendedLabel?.includes('Go') ? 'Upgrade to Go (Gin)' : adv.recommendedLabel?.includes('Hono') ? 'Upgrade to Hono + Zod' : adv.recommendedLabel);
  return { ...adv, title: hit.title, detail: hit.detail, ...(recommendedLabel ? { recommendedLabel } : {}) };
}

export function translateSelectionRationale(rationale: string): string {
  if (!isEn.value) return rationale;
  for (const [re, text] of RATIONALE_EN) if (re.test(rationale)) return text;
  return 'Defaulting to zero-dependency hardened architecture (minimal supply-chain attack surface & fast startup)';
}
