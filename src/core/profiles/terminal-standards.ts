/**
 * Isomorphic Terminal Form-Factor & Per-Layer Production Engineering Standards
 * (`src/core/profiles/terminal-standards.ts`).
 *
 * Zero `node:*` imports — shared by backend S1–S5 orchestrator, AGENTS.md charter generator,
 * Headless Chrome CDP viewport verifier, and the Vue 3 Web Console preview frames.
 */
import type { TargetType } from '../types.js';

export type TerminalFormFactor =
  | 'web'
  | 'miniprogram'
  | 'mobile-cross'
  | 'native-ios'
  | 'native-android'
  | 'api';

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

export const TERMINAL_PROFILES: Record<TerminalFormFactor, TerminalProfileSpec> = {
  miniprogram: {
    id: 'miniprogram',
    label: '小程序端（微信 / 支付宝 / 抖音 · Taro / UniApp）',
    shortBadge: '小程序 390px',
    defaultPreviewViewport: 'mobile',
    previewWidthPx: 390,
    previewHeightPx: 760,
    hasWechatCapsule: true,
    designFormContract:
      'MINI-PROGRAM TERMINAL FORM FACTOR (390px MOBILE CANVAS MANDATORY): Design strictly as a WeChat/Alipay Mini-Program inside a centered `max-width: 430px` phone shell — include a top status bar + custom navigation bar reserving right-side clearance (`padding-right: 104px`) for the native 87x32px WeChat capsule pill (··· | ◉), a sticky bottom TabBar (3–5 tabs with Safe Area bottom padding), touch targets >= 44px, and bottom-sheet drawers/action-sheets. NEVER render a 1280px desktop top navbar, multi-column marketing hero split, or desktop footer!',
    frontendStandards: [
      '包体与加载规范：主包体积严格 <= 2MB，非首屏页面强制拆分独立 `subPackages` 分包并启用 `lazyCodeLoading: "requiredComponents"` 按需注入；大图走 CDN/云存储压缩（WebP），禁打入本地静态大资源。',
      '渲染与通信性能：`setData` 仅传最小差量路径（严禁单次 `setData` 超过 256KB 或把全量长列表反复回传视图层）；高频滚动/动画使用 WXS / Skyline Worklet 或纯 CSS `transform`/`opacity`。',
      '安全区与胶囊避让：顶部自定义导航栏必须通过 `wx.getMenuButtonBoundingClientRect()` 动态避让状态栏与右上角胶囊按钮；底部 TabBar 与吸底 CTA 必须预留 `env(safe-area-inset-bottom)`；触控热区 >= 44x44px。',
      '宿主边界与合规安全：严禁依赖浏览器 `window`/`document`/`localStorage` DOM API（统一经平台 Adapter 适配 `wx.request`/`wx.getStorageSync`）；所有接口仅走 HTTPS 合法域名白名单；登录通过 `wx.login` code 换取后端 Session，遵循小程序隐私授权弹窗协议。',
    ],
  },
  'native-ios': {
    id: 'native-ios',
    label: '原生 iOS 端（SwiftUI / UIKit · Apple HIG）',
    shortBadge: '原生 iOS 390px',
    defaultPreviewViewport: 'mobile',
    previewWidthPx: 390,
    previewHeightPx: 760,
    hasWechatCapsule: false,
    designFormContract:
      'NATIVE iOS TERMINAL FORM FACTOR (390px APPLE HIG SHELL MANDATORY): Design strictly as an iOS app inside a centered `max-width: 430px` iPhone shell following Apple Human Interface Guidelines — translucent navigation bar with Large Title / back chevron, grouped inset list cards, iOS-style bottom TabBar with Home Indicator safe area, modal sheets (`.sheet`), and >= 44x44pt tap targets. NEVER render a 1280px desktop website navbar or footer!',
    frontendStandards: [
      '架构与并发：采用 MVVM + Clean Architecture 清晰分层（View -> ViewModel -> UseCase -> Repository），UI 状态更新严格标注 `@MainActor`，异步 IO 使用 Swift Concurrency (`async/await` + Task 取消传播)，闭包中注意 `[weak self]` 防止 ARC 循环引用与内存泄漏。',
      '交互与视觉规范：严格遵循 Apple HIG（44x44pt 最小触控区、Safe Area / Dynamic Island 避让、支持 Dynamic Type 字体缩放与 VoiceOver 无障碍标签、原生态 Sheet 与 Haptic 反馈）。',
      '数据与安全存储：Token/私钥/敏感凭据强制存放在 iOS Keychain Services（`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`），严禁写入 `UserDefaults` 或明文日志；启用 App Transport Security (ATS) 全链路 TLS。',
    ],
  },
  'native-android': {
    id: 'native-android',
    label: '原生 Android 端（Kotlin / Jetpack Compose · Material 3）',
    shortBadge: '原生 Android 390px',
    defaultPreviewViewport: 'mobile',
    previewWidthPx: 390,
    previewHeightPx: 760,
    hasWechatCapsule: false,
    designFormContract:
      'NATIVE ANDROID TERMINAL FORM FACTOR (390px MATERIAL 3 SHELL MANDATORY): Design strictly as an Android app inside a centered `max-width: 430px` mobile shell following Material 3 — TopAppBar, rounded tonal surfaces, Material 3 bottom NavigationBar with pill active indicator, Floating Action Button (FAB) where appropriate, Edge-to-Edge WindowInsets padding, and >= 48dp touch targets. NEVER render a 1280px desktop website navbar or footer!',
    frontendStandards: [
      '架构与单向数据流：采用 MVVM + Unidirectional Data Flow（`StateFlow` / `SharedFlow` + Kotlin Coroutines），UI 层 Compose 组件保持无状态纯函数（State Hoisting），长列表使用 `LazyColumn`/`LazyRow` + 稳定 `key` 避免无谓重组。',
      '系统适配与体验：遵循 Material 3 规范（>= 48dp 触控热区、Edge-to-Edge `WindowInsets` 状态栏/导航栏/IME 软键盘避让、TalkBack 无障碍 `contentDescription`）。',
      '安全与存储：本地结构化数据走 Room（参数化 DAO），敏感 Token/密钥走 Android Keystore + `EncryptedSharedPreferences`；配置 `network_security_config.xml` 禁用明文 HTTP，发布构建启用 R8/ProGuard 混淆与证书校验。',
    ],
  },
  'mobile-cross': {
    id: 'mobile-cross',
    label: '跨端移动 App（Expo React Native / Flutter）',
    shortBadge: '移动端 App 390px',
    defaultPreviewViewport: 'mobile',
    previewWidthPx: 390,
    previewHeightPx: 760,
    hasWechatCapsule: false,
    designFormContract:
      'MOBILE APP TERMINAL FORM FACTOR (390px PHONE SHELL MANDATORY): Design strictly as a mobile app inside a centered `max-width: 430px` phone shell — top Safe Area header, single-column or 2-column compact Bento cards (never cramming desktop 4-column grids!), sticky bottom TabBar with Home Indicator clearance, >= 44px touch targets, and bottom-sheet modals. NEVER render a 1280px desktop marketing navbar, giant multi-column desktop hero, or website footer!',
    frontendStandards: [
      '列表与帧率性能：长列表强制虚拟化（`FlatList`/`FlashList` 或 Flutter `ListView.builder`），交互动效下沉原生 UI 线程（Reanimated/Worklets 或 GPU Compositor），保证 60/120fps 零主线程掉帧。',
      '移动交互与适配：全页面包裹 SafeArea 与 `KeyboardAvoidingView` 避让软键盘，触控热区 >= 44x44pt，支持下拉刷新、乐观更新、弱网离线状态与 `Idempotency-Key` 断网重试防重提交。',
      '安全与持久化：敏感凭据/Token 严禁明文存入 `AsyncStorage`/`SharedPreferences`，必须使用 `expo-secure-store` / Keychain / Keystore；网络层统一封装超时与错误分级重试。',
    ],
  },
  web: {
    id: 'web',
    label: 'Web 端（桌面 / 响应式 Web 应用与官网）',
    shortBadge: 'Web 1280px',
    defaultPreviewViewport: 'desktop',
    previewWidthPx: 1280,
    previewHeightPx: 840,
    hasWechatCapsule: false,
    designFormContract:
      'WEB DESKTOP + RESPONSIVE FORM FACTOR (1280px DESKTOP + 390px MOBILE): Design a full-bleed responsive desktop experience (`1280px+` container with clean multi-column rhythm, frosted sticky top navbar, above-the-fold Hero + core interactive console) that cleanly collapses to a crisp `390px` mobile layout without horizontal overflow or card clipping.',
    frontendStandards: [
      'Core Web Vitals 与 120fps：严格控制 LCP/INP/CLS，仅动画化 GPU 合成属性（`transform`/`opacity`），按路由拆分代码包并启用静态资源 ETag/304 与 Gzip/Brotli 压缩。',
      '模块化分层与语义无障碍：视图组件与状态机/Domain/API Adapter 解耦（单文件 <= 300 行），语义化 HTML5 标签 + 键盘焦点可见 + WCAG AA 对比度（>= 4.5:1）。',
      'Web 安全底线：CSP 仅通过后端 HTTP 响应头下发（严禁在 HTML 写 `<meta CSP>`），100% 杜绝 `innerHTML`/`v-html`/`dangerouslySetInnerHTML`/内联 `onclick=` 与未固定外链 CDN。',
    ],
  },
  api: {
    id: 'api',
    label: '纯后端 / API 微服务',
    shortBadge: 'API 服务',
    defaultPreviewViewport: 'desktop',
    previewWidthPx: 1280,
    previewHeightPx: 840,
    hasWechatCapsule: false,
    designFormContract:
      'API SERVICE CONTRACT: Focus on OpenAPI 3.1 schema fidelity, health/readiness endpoints, and clean developer documentation.',
    frontendStandards: [],
  },
};

export const BACKEND_SERVICE_STANDARDS: readonly string[] = [
  '清晰分层与可扩展性（Ports & Adapters / Clean Architecture）：严格隔离 `Routes/Controller`（仅解析入参、鉴权、调用用例与返回 HTTP 响应）、`Service/Domain`（纯业务规则、状态机与不变量，零 HTTP 耦合）、`Repository/Adapter`（DB/Redis/MQ/三方外部端口），支持单测无痛替换依赖。',
  '接口契约与健壮性：RESTful 资源命名与语义状态码（`200/201/204/400/401/403/404/409/422/429/500`），统一错误结构（`code` / `message` / `requestId`），全量边界入参做 Schema 强校验（类型、长度、范围、白名单枚举）并限制请求体上限。',
  '高并发与高可用治理：写接口支持 `Idempotency-Key` 幂等防重；热点读路径配置有界 LRU + TTL 抖动（防雪崩）+ Singleflight（防击穿）+ 写后精准失效；外部 I/O 必配 `AbortSignal.timeout` + 熔断降级；支持 `SIGTERM` 优雅停机与 `/api/health` 就绪探针。',
  '全链路安全与可观测：全链路透传 `X-Request-Id` 与脱敏结构化 JSON 日志（禁打印密码/Token/密钥）；强制 RBAC 与资源归属权校验防 IDOR 越权；HTTP 安全头（CSP / `nosniff` / `DENY`）+ 滑动窗口限流；所有中间件/数据库仅绑定内网或 `127.0.0.1`。',
];

export const DATABASE_TABLE_STANDARDS: readonly string[] = [
  '命名与表结构规约：表名与字段全小写 `snake_case`（禁止 SQL 保留字与拼音缩写）；每张业务表必须具备清晰主键 `id` 及审计时间戳 `created_at`、`updated_at`（高频并发更新实体配 `version` 乐观锁，核心业务实体按需配 `deleted_at` 软删）。',
  '字段类型精度铁律：金额、余额、费率、数量等精确数值严禁使用 `FLOAT`/`DOUBLE`/`REAL`（必须使用最小整数单位如 `amount_cents`/`INTEGER` 或精确 `DECIMAL(18,8)`）；时间字段统一存储 UTC ISO-8601 或 `TIMESTAMPTZ`；枚举与状态加 `CHECK` 约束或显式字典定义。',
  '索引与查询性能：100% 参数化 SQL（严禁字符串拼接）；热路径禁写盲目 `SELECT *` 与循环内 N+1 SQL；所有外键列及高频 `WHERE` / `ORDER BY` 组合必须建立复合索引（高选择性列前置，遵循最左前缀原则）；列表查询严禁深 `OFFSET`，优先采用游标/Keyset 分页（`WHERE (created_at, id) < (?, ?)`）。',
  '事务一致性与迁移安全：多表/资金/状态联动写入必须包裹在原子 `runInTransaction` ACID 事务中；SQLite 开启 `PRAGMA journal_mode=WAL` 与 `busy_timeout`；数据库迁移 DDL 必须可重复/前向兼容，严禁无审批执行 `DROP TABLE` / `DROP COLUMN` / `TRUNCATE` 等破坏性语句。',
];

export function inferTerminalFormFactor(input: {
  requirement?: string;
  targetType?: TargetType | string;
  frontendFramework?: string;
}): TerminalFormFactor {
  const fw = (input.frontendFramework ?? '').toLowerCase();
  const req = (input.requirement ?? '').toLowerCase();

  if (fw === 'none' || input.targetType === 'api') return 'api';
  if (fw === 'taro-miniprogram' || fw === 'uniapp-miniprogram') return 'miniprogram';
  if (fw === 'ios-swiftui') return 'native-ios';
  if (fw === 'android-compose') return 'native-android';
  if (fw === 'expo-rn' || fw === 'flutter-mobile') return 'mobile-cross';

  if (/小程序|微信小程序|支付宝小程序|抖音小程序|\btaro\b|uni-?app|\bwxml\b|\bwxss\b|mini[\s-]?program/i.test(req)) {
    return 'miniprogram';
  }
  if (/原生\s*ios|\bswiftui\b|\buikit\b|ios\s*原生|iphone\s*原生/i.test(req)) {
    return 'native-ios';
  }
  if (/原生\s*android|安卓原生|jetpack\s*compose|android\s*原生|\bkotlin\s+app\b/i.test(req)) {
    return 'native-android';
  }
  if (
    input.targetType === 'mobile' ||
    /\bflutter\b|\bexpo\b|react\s*native|移动端\s*app|手机\s*app|移动应用|钱包\s*app|\bmobile\s*app\b/i.test(req)
  ) {
    return 'mobile-cross';
  }
  return 'web';
}

export function getTerminalProfileSpec(formFactor: TerminalFormFactor): TerminalProfileSpec {
  return TERMINAL_PROFILES[formFactor] ?? TERMINAL_PROFILES.web;
}

export function isMobileLikeTerminal(formFactor: TerminalFormFactor): boolean {
  return (
    formFactor === 'miniprogram' ||
    formFactor === 'mobile-cross' ||
    formFactor === 'native-ios' ||
    formFactor === 'native-android'
  );
}

/**
 * Formats concise per-layer industry standards block (Terminal Frontend + Backend Service + Database/Table)
 * for injection into AGENTS.md and S1/S2/S4 stage prompts.
 */
export function buildPerLayerStandardsCharterBlock(input: {
  requirement?: string;
  targetType: TargetType;
  frontendFramework?: string;
  isStaticMockOnly?: boolean;
}): string {
  const formFactor = inferTerminalFormFactor(input);
  const spec = getTerminalProfileSpec(formFactor);
  const sections: string[] = [
    `## 9. Terminal-Specific Frontend, Backend & Database Engineering Standards (${spec.label})`,
  ];

  if (spec.frontendStandards.length > 0) {
    sections.push(`### 9.1 终端前端规范（${spec.label}）`);
    for (const rule of spec.frontendStandards) {
      sections.push(`- ${rule}`);
    }
  }

  if (!input.isStaticMockOnly) {
    sections.push('### 9.2 后端服务层工程规范（可扩展 · 健壮 · 易维护 · 高安全 · 高性能）');
    for (const rule of BACKEND_SERVICE_STANDARDS) {
      sections.push(`- ${rule}`);
    }
    sections.push('### 9.3 数据库与表结构设计规范（PostgreSQL / SQLite 生产规约）');
    for (const rule of DATABASE_TABLE_STANDARDS) {
      sections.push(`- ${rule}`);
    }
  }

  return sections.join('\n');
}
