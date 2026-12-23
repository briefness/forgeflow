/**
 * Isomorphic Terminal Form-Factor & Per-Layer Production Engineering Standards.
 * Zero `node:*` imports — shared by S1–S5 orchestrator, AGENTS.md charter, Playwright verifier, and Vue Web Console.
 */
import type { TargetType } from '../types.js';

export type TerminalFormFactor =
  | 'web'
  | 'miniprogram'
  | 'mobile-cross'
  | 'hybrid-mobile'
  | 'native-ios'
  | 'native-android'
  | 'desktop'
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
    'MINI-PROGRAM TERMINAL FORM FACTOR (390px MOBILE CANVAS MANDATORY): Centered `max-width: 393px` phone shell — custom nav reserving `padding-right: 104px` for the 87x32px WeChat capsule pill (··· | ◉), viewport-anchored bottom TabBar (3–5 tabs + Safe Area, ALWAYS flush at viewport bottom via `position: fixed; bottom: 0` or full-height flex-column `display:flex; flex-direction:column; min-height:100dvh` + `main { flex:1 0 auto }` + `margin-top:auto`, NEVER floating mid-screen on short/empty tabs), >=44px touch targets, bottom-sheet drawers. Do NOT draw fake duplicate OS status bar / Dynamic Island / bottom home bar overlays. NEVER render a 1280px desktop navbar or footer!',
    [
      '包体与加载规范：主包体积严格 <= 2MB，非首屏拆分 `subPackages` 并启用 `lazyCodeLoading: "requiredComponents"`；大图走云存储压缩（WebP）。',
      '渲染与通信性能：`setData` 仅传最小差量路径（严禁单次 > 256KB）；高频动画用 WXS / Skyline Worklet 或纯 CSS `transform`/`opacity`。',
      '安全区与胶囊避让：顶部导航通过 `wx.getMenuButtonBoundingClientRect()` 动态避让胶囊；底部 TabBar 预留 `env(safe-area-inset-bottom)`；触控热区 >= 44x44px。',
      '宿主边界与合规安全：严禁依赖 `window`/`document`/`localStorage`；接口仅走 HTTPS 白名单；登录走 `wx.login` code 换 Session。',
      '防解包与反逆向基线：`project.config.json` 必须设置 `uploadWithSourceMap: false`、`minified: true`、`uglifyFileName: true`、`urlCheck: true`；严禁在包内残留 `.map` 或硬编码 `AppSecret`/HMAC 密钥；写请求携带 CSPRNG `X-Nonce` 与 `X-Timestamp`。',
      '提审合规与宿主避坑（微信 5.17 / 工信部）：首屏支持游客浏览（禁无理由强制登录墙与 `onLaunch` 弹窗授权）；隐私协议默认未勾选；禁用已废弃 `wx.getUserProfile`/`open-type="getUserInfo"`（改用 `chooseAvatar`+`nickname`）；`navigateTo` >=3 处时校验 `getCurrentPages().length >= 10` 降级 `redirectTo`；禁裸用 `100vh`（用 `100dvh`），按钮/TabBar 禁文本选中且消除点击高亮闪烁。',
    ]),
  mkProfile('native-ios', '原生 iOS 端（SwiftUI / UIKit · Apple HIG）', '原生 iOS 390px', true, false,
    'NATIVE iOS TERMINAL FORM FACTOR (390px APPLE HIG SHELL MANDATORY): Centered `max-width: 393px` iPhone shell — translucent nav bar with Large Title, grouped inset list cards, viewport-anchored iOS bottom TabBar (ALWAYS flush at viewport bottom via `position: fixed; bottom: 0` or full-height flex-column + `main { flex:1 0 auto }` + `margin-top:auto`, NEVER floating mid-screen on short/empty tabs) with Home Indicator safe area, modal `.sheet`, >=44x44pt tap targets. Do NOT draw fake duplicate OS status bar / Dynamic Island / bottom home bar overlays. NEVER render a 1280px desktop navbar or footer!',
    [
      '架构与并发：MVVM + Clean Architecture，UI 状态标注 `@MainActor`，异步走 Swift Concurrency (`async/await`)，注意 `[weak self]` 防循环引用。',
      '交互与视觉规范：遵循 Apple HIG（44x44pt 触控区、Safe Area/Dynamic Island 避让、Dynamic Type、VoiceOver、Haptic）。',
      '数据与安全存储：敏感凭据强制存 iOS Keychain Services（`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`），禁写 `UserDefaults`；启用 ATS 全链路 TLS。',
      '防逆向与运行时加固：Release 启用 Hermes 字节码（或等效符号剥离）、禁明文流量、内建调试器/Frida/Hook 完整性守卫，禁止客户端硬编码服务端密钥。',
      'App Store 5.1.1 与隐私提审红线：首屏支持游客浏览（内部管理端除外），系统权限按需延迟申请；隐私协议默认未勾选；若含账号注册必须提供「注销账号」入口；调用相机/定位/蓝牙/FaceID/麦克风/相册时须同步填写有效 `Info.plist` `NS*UsageDescription`。',
    ]),
  mkProfile('native-android', '原生 Android 端（Kotlin / Jetpack Compose · Material 3）', '原生 Android 390px', true, false,
    'NATIVE ANDROID TERMINAL FORM FACTOR (390px MATERIAL 3 SHELL MANDATORY): Centered `max-width: 393px` mobile shell — TopAppBar, tonal surfaces, viewport-anchored Material 3 bottom NavigationBar (ALWAYS flush at viewport bottom via `position: fixed; bottom: 0` or full-height flex-column + `main { flex:1 0 auto }` + `margin-top:auto`, NEVER floating mid-screen on short/empty tabs), FAB, Edge-to-Edge WindowInsets, >=48dp touch targets. Do NOT draw fake duplicate OS status bar / gesture bar overlays. NEVER render a 1280px desktop navbar or footer!',
    [
      '架构与单向数据流：MVVM + UDF（`StateFlow`/`SharedFlow` + Coroutines），Compose 无状态 State Hoisting，长列表用 `LazyColumn` + 稳定 `key`。',
      '系统适配与体验：Material 3（>=48dp 热区、Edge-to-Edge `WindowInsets` 避让、TalkBack `contentDescription`）。',
      '安全与存储：本地走 Room 参数化 DAO，敏感 Token 走 Android Keystore + `EncryptedSharedPreferences`；`network_security_config.xml` 禁明文 HTTP，发布启用 R8。',
      '防逆向与运行时加固：强制开启 R8/ProGuard 混淆与资源压缩、`android:allowBackup="false"`、禁明文 HTTP，内建 Root/Frida/Hook 完整性守卫并禁止硬编码服务端密钥。',
      '应用市场与隐私合规红线：首屏支持游客浏览（内部管理端除外），运行时权限按需延迟申请；隐私协议默认未勾选；若含账号注册必须提供「注销账号」入口与后端删除接口。',
    ]),
  mkProfile('mobile-cross', '跨端移动 App（Expo React Native / Flutter）', '移动端 App 390px', true, false,
    'MOBILE APP TERMINAL FORM FACTOR (390px PHONE SHELL MANDATORY): Centered `max-width: 393px` phone shell — top Safe Area header, 1–2 column compact Bento cards, viewport-anchored bottom TabBar (ALWAYS flush at viewport bottom via `position: fixed; bottom: 0` or full-height flex-column `display:flex; flex-direction:column; min-height:100dvh` + `main { flex:1 0 auto }` + `margin-top:auto`, NEVER floating mid-screen on short/empty tabs) with Home Indicator clearance, >=44px touch targets, bottom-sheet modals. Do NOT draw fake duplicate OS status bar / Dynamic Island / bottom home bar overlays. NEVER render a 1280px desktop navbar or footer!',
    [
      '列表与帧率性能：长列表强制虚拟化（`FlatList`/`FlashList` 或 `ListView.builder`），交互动效下沉原生 UI 线程，保证 60/120fps。',
      '移动交互与适配：包裹 SafeArea 与 `KeyboardAvoidingView`，触控热区 >= 44x44pt，支持下拉刷新、乐观更新、离线态与 `Idempotency-Key` 防重。',
      '安全与持久化：敏感凭据强制使用 `expo-secure-store` / Keychain / Keystore，严禁明文存 `AsyncStorage`/`SharedPreferences`。',
      '防逆向与二进制加固：强制启用 Hermes 字节码（`jsEngine: "hermes"`）、Android R8/ProGuard 混淆压缩、`android.allowBackup: false`、`usesCleartextTraffic: false` 及运行时调试器/Frida/Hook 完整性守卫。',
      '双端提审与体验底线（App Store 5.1.1 / 工信部）：首屏免强制登录墙与启动即弹权限（内部管理端除外）；隐私协议默认未勾选；含注册必配「注销账号」；调用硬件 API 须同步配置 `expo.ios.infoPlist` `NS*UsageDescription`；WebView/样式禁裸用 `100vh`（改 `100dvh`）并配置 `-webkit-tap-highlight-color: transparent` 与按钮 `user-select: none`。',
    ]),
  mkProfile('hybrid-mobile', '混合开发 App（Capacitor / WebView Hybrid · iOS & Android）', 'Hybrid App 390px', true, false,
    'HYBRID MOBILE TERMINAL FORM FACTOR (390px WEBVIEW SHELL MANDATORY): Centered `max-width: 393px` phone shell with `viewport-fit=cover`, `env(safe-area-inset-top/bottom)` clearance, viewport-anchored bottom TabBar (ALWAYS flush at viewport bottom via `position: fixed; bottom: 0` or full-height flex-column + `main { flex:1 0 auto }` + `margin-top:auto`, NEVER floating mid-screen on short/empty tabs), >=44px touch targets, and offline fallback state. Do NOT draw fake duplicate OS status bar / Dynamic Island / bottom home bar overlays. NEVER render a 1280px desktop navbar or footer!',
    [
      'JSBridge 与 WebView 安全底线（P0）：严格配置 `allowNavigation` / `originWhitelist` 白名单（严禁 `*`）；`postMessage` 强制校验 `event.origin`；禁用 Android `setAllowUniversalAccessFromFileURLs`。',
      '容器与安全区适配：`viewport-fit=cover` + `env(safe-area-inset-*)` 避让刘海/灵动岛与底部手势条，处理软键盘弹起与橡皮筋滚动穿透。',
      '弱网与离线兜底：内置离线/加载失败友好降级页与重试按钮，敏感凭据走原生 Secure Storage 插件而非明文 `localStorage`。',
      '双端提审与移动触控底线：首屏免强制登录墙（内部管理端除外）；隐私协议默认未勾选；含注册必配「注销账号」；调用原生硬件插件须同步 `Info.plist` `NS*UsageDescription`；全站使用 `100dvh` 替代裸 `100vh`，设置 `-webkit-tap-highlight-color: transparent` 与按钮/Tab `user-select: none`。',
    ]),
  mkProfile('desktop', '桌面客户端（Electron / Tauri v2 · macOS / Windows）', '桌面端 1280px', false, false,
    'DESKTOP CLIENT FORM FACTOR (1024px–1440px RESIZABLE SHELL): Clean native-feel titlebar/sidebar layout scaling gracefully from `1024×680` minimum window to widescreen without horizontal overflow, keyboard shortcut hints, and crisp offline-first local state.',
    [
      '进程沙箱与防 RCE 红线（P0）：Electron 强制 `nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、`webSecurity: true`，`preload` 仅通过 `contextBridge` 暴露最小参数化接口（禁透传 `ipcRenderer`/`fs`/`child_process`）；`shell.openExternal` 仅放行 `https:`/`mailto:`；Tauri v2 必配非空 CSP 与最小权限 `capabilities/*.json`。',
      '窗口与本地存储生命周期：最小 `1024×680` 至超宽屏自适应零溢出；应用退出/收到 `SIGTERM` 时优雅刷盘关闭本地 SQLite 与监听句柄。',
      '性能与体验：主进程禁同步阻塞 I/O，重任务下沉 Worker/Rust 命令，提供明确键盘快捷键与原生菜单体验。',
    ]),
  mkProfile('web', 'Web 端（桌面 / 响应式 Web 应用与官网）', 'Web 1280px', false, false,
    'WEB DESKTOP + RESPONSIVE FORM FACTOR (1280px DESKTOP + 390px MOBILE): Full-bleed responsive desktop (`1280px+`, frosted sticky navbar, above-the-fold Hero + core console) collapsing cleanly to `390px` mobile with zero horizontal overflow.',
    [
      'Core Web Vitals 与 120fps：控制 LCP/INP/CLS，仅动画化 GPU 属性（`transform`/`opacity`），按路由拆包并启用 ETag/304 与 Gzip/Brotli。',
      '模块化分层与无障碍：视图与状态机/Domain/Adapter 解耦（单文件 <= 300 行），语义 HTML5 + 焦点可见 + WCAG AA (>= 4.5:1)。',
      'Web 安全底线：CSP 仅通过后端 HTTP 响应头下发（禁 HTML `<meta CSP>`），100% 杜绝 `innerHTML`/`v-html`/`dangerouslySetInnerHTML`/内联 `onclick=` 与外链 CDN。',
      '防扒包与防重放基线：生产 `public/` 与 `dist/` 严禁残留 `.map` SourceMap、`vConsole`/`eruda` 或 `debugger;`；提供 `/robots.txt`（`Disallow: /api/`）并拦截 `/*.map`/`/.git`/`/.env`；写请求附带 `X-Timestamp`、CSPRNG `X-Nonce` 与 SHA-256 `X-Payload-Hash`。',
    ]),
  mkProfile('api', '纯后端 / API 微服务', 'API 服务', false, false,
    'API SERVICE CONTRACT: Focus on OpenAPI 3.1 schema fidelity, health/readiness endpoints, and clean developer documentation.',
    []),
]) as Record<TerminalFormFactor, TerminalProfileSpec>;

export const BACKEND_SERVICE_STANDARDS: readonly string[] = [
  '清晰分层（Ports & Adapters）：严格隔离 `Routes/Controller`、`Service/Domain`（零 HTTP 耦合）、`Repository/Adapter`（DB/Redis/MQ），支持单测无痛替换依赖。',
  '接口契约与健壮性：RESTful 命名与语义状态码，统一错误结构（`code`/`message`/`requestId`），全量入参 Schema 强校验并限制请求体上限；错误响应严禁泄露 `err.stack` 堆栈或内部绝对路径。',
  '高并发与高可用：写接口支持 `Idempotency-Key` 幂等；热点读配 LRU + TTL 抖动 + Singleflight + 写后失效；外部 I/O 配超时与熔断；支持 `SIGTERM` 优雅停机与 `/api/health`。',
  '密码学与防污染红线：Token/OTP/Session/Nonce/交易流水号严禁 `Math.random()`，强制 `crypto.randomUUID()`/`randomBytes()`/`randomInt()`；签名比对强制 `crypto.timingSafeEqual`；密码哈希强制 `scrypt`/`argon2`/`bcrypt`（禁 MD5/SHA1）；杜绝原型链污染（过滤 `__proto__`/`constructor`/`prototype`）与 Mass-Assignment 批量透传。',
  '全链路安全与可观测：透传 `X-Request-Id` 与脱敏 JSON 日志；RBAC 与归属权校验防 IDOR；HTTP 安全头 + 滑动窗口限流；严禁 `Access-Control-Allow-Origin: *` 与 `Access-Control-Allow-Credentials: true` 共存；敏感/写接口强制 `Cache-Control: no-store`；DB/Redis/MQ 仅绑定内网或 `127.0.0.1`。',
  '防抓包重放与防 AI 自动化破解：接入 `createRequestIntegrityGuard`（`X-Timestamp` 时间窗 + 有界 LRU `X-Nonce` 防重放 + `crypto.timingSafeEqual` 校验 `X-Payload-Hash`/`X-Signature`）；拦截扫描器 UA 与隐藏产物（`/.env`/`/.git`/`*.map`/`*.sqlite`）；去除 `X-Powered-By` 指纹；主键值强制 CSPRNG UUID/ULID 防止顺序枚举。',
  '纵深数据端防护（非云厂商极限）：接入 `data-security.mjs` 实现 `parseAndSanitizeJsonBody`（嵌套深度/键洪泛/空字节/原型污染清洗）、`hardenHttpServerSockets`（Slowloris 超时与头数上限）、`createAuthBruteForceGuard`（账号+IP 双维指数退避锁定）、`safeOutboundFetch`（出站防 SSRF/DNS Rebinding/元数据 IP）与 `verifyUploadMagicBytes`（文件魔数强校验防木马伪装）。',
];

export const DATABASE_TABLE_STANDARDS: readonly string[] = [
  '命名与表结构：全小写 `snake_case`，必备 `id`、`created_at`、`updated_at`（按需配 `version` 乐观锁与 `deleted_at` 软删）。',
  '字段精度铁律：金额/余额/费率严禁 `FLOAT`/`DOUBLE`/`REAL`（用整数分或 `DECIMAL(18,8)`）；时间统一 UTC ISO-8601/`TIMESTAMPTZ`；枚举与范围强制加 `CHECK` 约束。',
  '索引、查询与脱敏：100% 参数化 SQL；禁盲目 `SELECT *` 与 N+1；敏感凭据列（`password_hash`/`private_key`/`pay_password`/`secret`）严禁序列化返回客户端；外键与高频 `WHERE`/`ORDER BY` 建复合索引；列表优先游标/Keyset 分页。',
  '事务、外键与迁移安全：多表联动写入裹入 `runInTransaction` ACID 事务；SQLite 强制开启 `PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;`；迁移 DDL 前向兼容，禁无审批破坏性语句。',
  '防拖库与防内鬼篡改：SQLite 启用 `PRAGMA secure_delete = ON; PRAGMA trusted_schema = OFF;` 并锁死 DB/WAL/SHM 文件权限 `0o600`；PII 敏感列用 `AES-256-GCM` 字段级加密（多版本 `kid` 轮换 + HMAC 盲索引）；会话 Token 仅落盘 `SHA-256` 哈希；`audit_logs` 采用 `prev_hash`/`entry_hash` 防篡改哈希链并提供 `verifyAuditChain()`。',
];

export function inferTerminalFormFactor(input: { requirement?: string; targetType?: TargetType | string; frontendFramework?: string }): TerminalFormFactor {
  const fw = (input.frontendFramework ?? '').toLowerCase();
  const req = (input.requirement ?? '').toLowerCase();
  if (fw === 'none' || input.targetType === 'api') return 'api';
  if (fw === 'electron-desktop' || fw === 'tauri-desktop' || input.targetType === 'desktop') return 'desktop';
  if (fw === 'capacitor-hybrid') return 'hybrid-mobile';
  if (fw === 'taro-miniprogram' || fw === 'uniapp-miniprogram') return 'miniprogram';
  if (fw === 'ios-swiftui') return 'native-ios';
  if (fw === 'android-compose') return 'native-android';
  if (fw === 'expo-rn' || fw === 'flutter-mobile') return 'mobile-cross';
  if (/\belectron\b|\btauri\b|桌面端|桌面客户端|桌面应用|mac\s*客户端|windows\s*客户端|pc\s*客户端/i.test(req)) return 'desktop';
  if (/\bcapacitor\b|\bcordova\b|混合开发|hybrid\s*app|h5\s*套壳|webview\s*容器|jsbridge/i.test(req)) return 'hybrid-mobile';
  if (/小程序|微信小程序|支付宝小程序|抖音小程序|\btaro\b|uni-?app|\bwxml\b|\bwxss\b|mini[\s-]?program/i.test(req)) return 'miniprogram';
  if (/原生\s*ios|\bswiftui\b|\buikit\b|ios\s*原生|iphone\s*原生/i.test(req)) return 'native-ios';
  if (/原生\s*android|安卓原生|jetpack\s*compose|android\s*原生|\bkotlin\s+app\b/i.test(req)) return 'native-android';
  if (input.targetType === 'mobile' || /\bflutter\b|\bexpo\b|react\s*native|移动端\s*app|手机\s*app|移动应用|钱包\s*app|\bmobile\s*app\b/i.test(req)) return 'mobile-cross';
  return 'web';
}

export const getTerminalProfileSpec = (formFactor: TerminalFormFactor): TerminalProfileSpec =>
  TERMINAL_PROFILES[formFactor] ?? TERMINAL_PROFILES.web;

export const isMobileLikeTerminal = (f: TerminalFormFactor): boolean =>
  f === 'miniprogram' || f === 'mobile-cross' || f === 'hybrid-mobile' || f === 'native-ios' || f === 'native-android';

export function inferDomainRiskSignals(input: { requirement?: string; isStaticMockOnly?: boolean }): {
  financialLedger: boolean;
  rbacMultiTenant: boolean;
} {
  if (input.isStaticMockOnly) return { financialLedger: false, rbacMultiTenant: false };
  const req = input.requirement ?? '';
  const mockNegated = /无真实资金|仅展示|纯前端\s*mock|无后端/i.test(req);
  const financialLedger = !mockNegated && /支付结算|转账|提现|充值|账本|复式记账|钱包余额|撮合交易|清结算|收银台|计费扣款|\bledger\b|\bwallet\s+balance\b|\bpayment\s+settlement\b|\bdouble[\s-]?entry\b/i.test(req);
  const rbacMultiTenant = /多租户|角色权限|\brbac\b|多角色|权限隔离|子账号|\bmulti[\s-]?tenant\b/i.test(req);
  return { financialLedger, rbacMultiTenant };
}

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
    const risks = inferDomainRiskSignals({ requirement: input.requirement, isStaticMockOnly: input.isStaticMockOnly });
    if (risks.financialLedger) {
      out.push(
        '### 9.4 金融与资金账本硬契约（S5 强制实测）',
        '- 金额/余额/费率严禁 `FLOAT`/`DOUBLE`/`REAL` 与 JS 浮点运算，统一采用整数最小单位（分/聪/wei）或 `DECIMAL(18,8)`。',
        '- 数据库引擎兜底约束：钱包/账户余额列强制 `CHECK (balance_cents >= 0)`，流水/转账金额列强制 `CHECK (amount_cents > 0)`，并开启外键约束，从 DB 层封死负余额与负数冲正。',
        '- 负数盗币与边界防线：入参金额强制 `Number.isSafeInteger(amountCents) && amountCents > 0`（严防 `amount: -100` 反向加钱、`0`、`NaN`、`Infinity`、小数截断与超安全整数溢出）；价格/手续费/余额强制服务端权威计算，严禁信任客户端传入的 `price`/`fee`/`balance`/`role`。',
        '- 并发锁与试算平衡：扣款/转账必须使用 `BEGIN IMMEDIATE` / `FOR UPDATE` / `runInTransaction` 原子条件更新（`WHERE balance_cents >= ?`）并同步写入追加式不可篡改流水表（`ledger_entries` 禁 `DELETE`/`UPDATE` 金额），保证「期初余额 - 期末余额 === 成功扣款流水总和」。',
        '- 幂等、回调防伪与防缓存：资金写接口强制校验 `Idempotency-Key` 防重扣（同一 `Idempotency-Key` 携带不同载荷必须返回 `409 Conflict`）；订单/支付状态机单向不可逆；Webhook 必验 HMAC/`crypto.timingSafeEqual` + 时间戳防重放窗口（`<= 300s`）+ 事件 ID 幂等去重；所有金融接口强制 `Cache-Control: no-store`，严禁在响应、日志或 `localStorage` 暴露私钥、助记词、CVV、支付密码。',
        '- 金融测试契约：凡涉及真实资金/账本/撮合项目，必须在 `.pipeline/financial-contract.json` 声明 `setupEndpoint`、`balanceEndpoint`、`debitEndpoint`（可选 `transferEndpoint` / `transferPayloadAB` / `transferPayloadBA` / `balanceAEndpoint` / `balanceBEndpoint` / `webhookEndpoint`），确保 S5 实测直达真实资金路由而非回退通用接口。',
        '- 金融风控与双人复核（`financial_strict` 分级按需启用）：高额出金与手工调账接入 `createFinancialVelocityAndApprovalGuard`，强制单笔限额、24h 滚动限频与制单人 ≠ 复核人（Maker-Checker 防自批）。',
      );
    }
    if (risks.rbacMultiTenant) {
      out.push(
        '### 9.5 多角色鉴权与防越权 IDOR 契约（S5 强制实测）',
        '- 私有接口未携带有效凭据统一返回 `401/403`；一切读写改删 SQL 必须绑定归属条件（`WHERE id = ? AND user_id = ?` 或租户隔离条件 `tenant_id = ?`），严防越权 IDOR。',
      );
    }
  }
  return out.join('\n');
}
