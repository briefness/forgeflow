/**
 * Isomorphic Terminal Form-Factor & Per-Layer Production Engineering Standards.
 * Zero `node:*` imports — shared by S1–S5 orchestrator, AGENTS.md charter, Playwright verifier, and Vue Web Console.
 */
import type { TargetType } from '../types.js';

export type TerminalFormFactor = 'web' | 'miniprogram' | 'mobile-cross' | 'native-ios' | 'native-android' | 'api';

export interface TerminalProfileSpec {
  id: TerminalFormFactor;
  label: string;
  shortBadge: string;
  defaultPreviewViewport: 'desktop' | 'mobile';
  previewWidthPx: number;
  previewHeightPx: number;
  hasWechatCapsule: boolean;
  designFormContract: string;
  frontendStandards: string[];
}

const mkProfile = (
  id: TerminalFormFactor, label: string, shortBadge: string, mobile: boolean, hasWechatCapsule: boolean,
  designFormContract: string, frontendStandards: string[]
): [TerminalFormFactor, TerminalProfileSpec] => [id, {
  id, label, shortBadge,
  defaultPreviewViewport: mobile ? 'mobile' : 'desktop',
  previewWidthPx: mobile ? 390 : 1280,
  previewHeightPx: mobile ? 760 : 840,
  hasWechatCapsule, designFormContract, frontendStandards,
}];

export const TERMINAL_PROFILES: Record<TerminalFormFactor, TerminalProfileSpec> = Object.fromEntries([
  mkProfile('miniprogram', '小程序端（微信 / 支付宝 / 抖音 · Taro / UniApp）', '小程序 390px', true, true,
    'MINI-PROGRAM TERMINAL FORM FACTOR (390px MOBILE CANVAS MANDATORY): Centered `max-width: 430px` phone shell — top status bar + custom nav reserving `padding-right: 104px` for the 87x32px WeChat capsule pill (··· | ◉), sticky bottom TabBar (3–5 tabs + Safe Area), >=44px touch targets, bottom-sheet drawers. NEVER render a 1280px desktop navbar or footer!',
    [
      '包体与加载规范：主包体积严格 <= 2MB，非首屏拆分 `subPackages` 并启用 `lazyCodeLoading: "requiredComponents"`；大图走云存储压缩（WebP）。',
      '渲染与通信性能：`setData` 仅传最小差量路径（严禁单次 > 256KB）；高频动画用 WXS / Skyline Worklet 或纯 CSS `transform`/`opacity`。',
      '安全区与胶囊避让：顶部导航通过 `wx.getMenuButtonBoundingClientRect()` 动态避让胶囊；底部 TabBar 预留 `env(safe-area-inset-bottom)`；触控热区 >= 44x44px。',
      '宿主边界与合规安全：严禁依赖 `window`/`document`/`localStorage`；接口仅走 HTTPS 白名单；登录走 `wx.login` code 换 Session。',
    ]),
  mkProfile('native-ios', '原生 iOS 端（SwiftUI / UIKit · Apple HIG）', '原生 iOS 390px', true, false,
    'NATIVE iOS TERMINAL FORM FACTOR (390px APPLE HIG SHELL MANDATORY): Centered `max-width: 430px` iPhone shell — translucent nav bar with Large Title, grouped inset list cards, iOS bottom TabBar with Home Indicator safe area, modal `.sheet`, >=44x44pt tap targets. NEVER render a 1280px desktop navbar or footer!',
    [
      '架构与并发：MVVM + Clean Architecture，UI 状态标注 `@MainActor`，异步走 Swift Concurrency (`async/await`)，注意 `[weak self]` 防循环引用。',
      '交互与视觉规范：遵循 Apple HIG（44x44pt 触控区、Safe Area/Dynamic Island 避让、Dynamic Type、VoiceOver、Haptic）。',
      '数据与安全存储：敏感凭据强制存 iOS Keychain Services（`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`），禁写 `UserDefaults`；启用 ATS 全链路 TLS。',
    ]),
  mkProfile('native-android', '原生 Android 端（Kotlin / Jetpack Compose · Material 3）', '原生 Android 390px', true, false,
    'NATIVE ANDROID TERMINAL FORM FACTOR (390px MATERIAL 3 SHELL MANDATORY): Centered `max-width: 430px` mobile shell — TopAppBar, tonal surfaces, Material 3 bottom NavigationBar, FAB, Edge-to-Edge WindowInsets, >=48dp touch targets. NEVER render a 1280px desktop navbar or footer!',
    [
      '架构与单向数据流：MVVM + UDF（`StateFlow`/`SharedFlow` + Coroutines），Compose 无状态 State Hoisting，长列表用 `LazyColumn` + 稳定 `key`。',
      '系统适配与体验：Material 3（>=48dp 热区、Edge-to-Edge `WindowInsets` 避让、TalkBack `contentDescription`）。',
      '安全与存储：本地走 Room 参数化 DAO，敏感 Token 走 Android Keystore + `EncryptedSharedPreferences`；`network_security_config.xml` 禁明文 HTTP，发布启用 R8。',
    ]),
  mkProfile('mobile-cross', '跨端移动 App（Expo React Native / Flutter）', '移动端 App 390px', true, false,
    'MOBILE APP TERMINAL FORM FACTOR (390px PHONE SHELL MANDATORY): Centered `max-width: 430px` phone shell — top Safe Area header, 1–2 column compact Bento cards, sticky bottom TabBar with Home Indicator clearance, >=44px touch targets, bottom-sheet modals. NEVER render a 1280px desktop navbar or footer!',
    [
      '列表与帧率性能：长列表强制虚拟化（`FlatList`/`FlashList` 或 `ListView.builder`），交互动效下沉原生 UI 线程，保证 60/120fps。',
      '移动交互与适配：包裹 SafeArea 与 `KeyboardAvoidingView`，触控热区 >= 44x44pt，支持下拉刷新、乐观更新、离线态与 `Idempotency-Key` 防重。',
      '安全与持久化：敏感凭据强制使用 `expo-secure-store` / Keychain / Keystore，严禁明文存 `AsyncStorage`/`SharedPreferences`。',
    ]),
  mkProfile('web', 'Web 端（桌面 / 响应式 Web 应用与官网）', 'Web 1280px', false, false,
    'WEB DESKTOP + RESPONSIVE FORM FACTOR (1280px DESKTOP + 390px MOBILE): Full-bleed responsive desktop (`1280px+`, frosted sticky navbar, above-the-fold Hero + core console) collapsing cleanly to `390px` mobile with zero horizontal overflow.',
    [
      'Core Web Vitals 与 120fps：控制 LCP/INP/CLS，仅动画化 GPU 属性（`transform`/`opacity`），按路由拆包并启用 ETag/304 与 Gzip/Brotli。',
      '模块化分层与无障碍：视图与状态机/Domain/Adapter 解耦（单文件 <= 300 行），语义 HTML5 + 焦点可见 + WCAG AA (>= 4.5:1)。',
      'Web 安全底线：CSP 仅通过后端 HTTP 响应头下发（禁 HTML `<meta CSP>`），100% 杜绝 `innerHTML`/`v-html`/`dangerouslySetInnerHTML`/内联 `onclick=` 与外链 CDN。',
    ]),
  mkProfile('api', '纯后端 / API 微服务', 'API 服务', false, false,
    'API SERVICE CONTRACT: Focus on OpenAPI 3.1 schema fidelity, health/readiness endpoints, and clean developer documentation.',
    []),
]) as Record<TerminalFormFactor, TerminalProfileSpec>;

export const BACKEND_SERVICE_STANDARDS: readonly string[] = [
  '清晰分层（Ports & Adapters）：严格隔离 `Routes/Controller`、`Service/Domain`（零 HTTP 耦合）、`Repository/Adapter`（DB/Redis/MQ），支持单测无痛替换依赖。',
  '接口契约与健壮性：RESTful 命名与语义状态码，统一错误结构（`code`/`message`/`requestId`），全量入参 Schema 强校验并限制请求体上限。',
  '高并发与高可用：写接口支持 `Idempotency-Key` 幂等；热点读配 LRU + TTL 抖动 + Singleflight + 写后失效；外部 I/O 配超时与熔断；支持 `SIGTERM` 优雅停机与 `/api/health`。',
  '全链路安全与可观测：透传 `X-Request-Id` 与脱敏 JSON 日志；RBAC 与归属权校验防 IDOR；HTTP 安全头 + 滑动窗口限流；DB/Redis/MQ 仅绑定内网或 `127.0.0.1`。',
];

export const DATABASE_TABLE_STANDARDS: readonly string[] = [
  '命名与表结构：全小写 `snake_case`，必备 `id`、`created_at`、`updated_at`（按需配 `version` 乐观锁与 `deleted_at` 软删）。',
  '字段精度铁律：金额/余额/费率严禁 `FLOAT`/`DOUBLE`/`REAL`（用整数分或 `DECIMAL(18,8)`）；时间统一 UTC ISO-8601/`TIMESTAMPTZ`；枚举加 `CHECK` 约束。',
  '索引与查询：100% 参数化 SQL；禁盲目 `SELECT *` 与 N+1；外键与高频 `WHERE`/`ORDER BY` 建复合索引；列表优先游标/Keyset 分页。',
  '事务与迁移安全：多表联动写入裹入 `runInTransaction` ACID 事务；SQLite 开启 WAL 与 `busy_timeout`；迁移 DDL 前向兼容，禁无审批破坏性语句。',
];

export function inferTerminalFormFactor(input: { requirement?: string; targetType?: TargetType | string; frontendFramework?: string }): TerminalFormFactor {
  const fw = (input.frontendFramework ?? '').toLowerCase();
  const req = (input.requirement ?? '').toLowerCase();
  if (fw === 'none' || input.targetType === 'api') return 'api';
  if (fw === 'taro-miniprogram' || fw === 'uniapp-miniprogram') return 'miniprogram';
  if (fw === 'ios-swiftui') return 'native-ios';
  if (fw === 'android-compose') return 'native-android';
  if (fw === 'expo-rn' || fw === 'flutter-mobile') return 'mobile-cross';
  if (/小程序|微信小程序|支付宝小程序|抖音小程序|\btaro\b|uni-?app|\bwxml\b|\bwxss\b|mini[\s-]?program/i.test(req)) return 'miniprogram';
  if (/原生\s*ios|\bswiftui\b|\buikit\b|ios\s*原生|iphone\s*原生/i.test(req)) return 'native-ios';
  if (/原生\s*android|安卓原生|jetpack\s*compose|android\s*原生|\bkotlin\s+app\b/i.test(req)) return 'native-android';
  if (input.targetType === 'mobile' || /\bflutter\b|\bexpo\b|react\s*native|移动端\s*app|手机\s*app|移动应用|钱包\s*app|\bmobile\s*app\b/i.test(req)) return 'mobile-cross';
  return 'web';
}

export const getTerminalProfileSpec = (formFactor: TerminalFormFactor): TerminalProfileSpec =>
  TERMINAL_PROFILES[formFactor] ?? TERMINAL_PROFILES.web;

export const isMobileLikeTerminal = (f: TerminalFormFactor): boolean =>
  f === 'miniprogram' || f === 'mobile-cross' || f === 'native-ios' || f === 'native-android';

export function buildPerLayerStandardsCharterBlock(input: {
  requirement?: string;
  targetType: TargetType;
  frontendFramework?: string;
  isStaticMockOnly?: boolean;
}): string {
  const spec = getTerminalProfileSpec(inferTerminalFormFactor(input));
  const out = [`## 9. Terminal-Specific Frontend, Backend & Database Engineering Standards (${spec.label})`];
  if (spec.frontendStandards.length) {
    out.push(`### 9.1 终端前端规范（${spec.label}）`, ...spec.frontendStandards.map((r) => `- ${r}`));
  }
  if (!input.isStaticMockOnly) {
    out.push(
      '### 9.2 后端服务层工程规范（可扩展 · 健壮 · 易维护 · 高安全 · 高性能）',
      ...BACKEND_SERVICE_STANDARDS.map((r) => `- ${r}`),
      '### 9.3 数据库与表结构设计规范（PostgreSQL / SQLite 生产规约）',
      ...DATABASE_TABLE_STANDARDS.map((r) => `- ${r}`),
    );
  }
  return out.join('\n');
}
