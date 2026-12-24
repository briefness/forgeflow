import type { ProfileMeta } from '../../../src/core/profiles/types.js';
import type { StageId } from '../../../src/core/types.js';
import type { DeployTargetMeta, MobileTestTargetMeta } from '../lib/api.js';
import { isEn } from './index.js';
import { lookupStackEntryEn } from './catalog-translations.js';

const STAGE_EN: Readonly<Record<string, { label: string; description: string }>> = {
  S1_PRD_STACK: {
    label: 'PRD & Stack',
    description: 'Parse requirements or change deltas, clarify scope boundaries, and match optimal stack profile',
  },
  S2_ARCH_DB: {
    label: 'Architecture & Design',
    description: 'Generate system architecture, SQL DDL, OpenAPI contracts, and UI design prototype (preserving brownfield styles)',
  },
  S3_TASKS_TESTS: {
    label: 'Slices & Test Lock',
    description: 'Scaffold profile contracts, split vertical task slices, and lock SHA-256 acceptance tests',
  },
  S4_BUILD_HEAL: {
    label: 'Build & Self-Heal',
    description: 'Run security/migration guards, L1/L2/L3 quality gates, and 6-layer anti-loop self-healing engine',
  },
  S5_STAGE_VERIFY: {
    label: 'Staging & Verify',
    description: 'Run production build, staging boot, multi-dimensional runtime verification, and visual evidence capture',
  },
  S6_DEPLOY_VERIFY: {
    label: 'Release & Watchdog',
    description: 'Tag immutable Git release, run live health probes, and auto-rollback to last healthy tag on failure',
  },
};

const PROFILE_EN: Readonly<Record<string, { name: string; tagline: string }>> = {
  'web-fullstack': {
    name: 'Full-Stack Web Application',
    tagline: 'Responsive Web UI + REST API + hardened embedded/relational persistence & 1:1 Figma design sync',
  },
  'mobile-expo': {
    name: 'Mobile App (iOS / Android · Expo RN)',
    tagline: 'Cross-platform mobile app + companion backend API + virtual device & Maestro touch verification',
  },
  'api-service': {
    name: 'Backend API Microservice',
    tagline: 'Headless REST service with strict schema validation, ACID persistence, anti-replay & concurrency stress gates',
  },
};

const RUNNER_NAME_EN: Readonly<Record<string, string>> = {
  'builtin-sandbox': 'Built-in Offline Sandbox ($0 Demo)',
  'api-deepseek': 'DeepSeek / SiliconFlow API',
  'api-cn': 'Qwen / Doubao / GLM / Kimi API',
  'api-openai': 'OpenAI / OpenRouter API',
  'api-anthropic': 'Anthropic Claude API',
  'api-gemini': 'Google Gemini API',
  'api-ollama': 'Local Ollama / vLLM (Keyless)',
  'cli-claude': 'Claude Code CLI',
  'cli-codex': 'OpenAI Codex CLI',
  'cli-gemini': 'Google Gemini CLI',
};

const MOBILE_TARGET_EN: Readonly<Record<string, { label: string; description: string; endpointPlaceholder?: string }>> = {
  auto: {
    label: 'Auto Select (Real Device First + Fallback)',
    description: 'Gracefully falls back: Remote farm/ADB → Local USB/Simulator → ReDroid cloud phone → Cloud contract checks',
  },
  'local-usb': {
    label: 'Local USB Device / iOS Simulator',
    description: 'Runs Maestro CLI UI & offline flows on a connected Android ADB device or macOS iOS Simulator',
  },
  'remote-adb': {
    label: 'Remote ADB Device (GADS / Sonic / STF)',
    description: 'Connects to LAN/remote device tunnels via adb connect with screenshot & logcat crash capture',
    endpointPlaceholder: '192.168.1.50:5555',
  },
  'appium-farm': {
    label: 'Appium Device Farm / Sonic / GADS API',
    description: 'Dispatches automated sessions to a private device farm HTTP scheduler with online device discovery',
    endpointPlaceholder: 'http://192.168.1.60:4723',
  },
  'cloud-farm': {
    label: 'Cloud Device Farm (BrowserStack / Firebase / Maestro Cloud)',
    description: 'Submits Maestro flows & build contracts via HTTP (reads token from CLOUD_DEVICE_FARM_TOKEN secret)',
    endpointPlaceholder: 'https://api.device-farm.example.com/v1/runs',
  },
  'redroid-docker': {
    label: 'ReDroid Docker Cloud Phone',
    description: 'Connects to a ReDroid Android container via adb connect redroid:5555',
    endpointPlaceholder: 'redroid:5555',
  },
  'contract-only': {
    label: 'Cloud Contract & 4D Checks Only (No Device)',
    description: 'Runs manifest checks, Maestro↔testID sync, safe-area hygiene, weak-network safety & backend stress tests',
  },
};

const DEPLOY_TARGET_EN: Readonly<Record<string, { label: string; description: string; endpointPlaceholder?: string }>> = {
  'local-sandbox': {
    label: 'Local Isolated Sandbox (Default)',
    description: 'Runs build & staging scripts with ephemeral-port HTTP probes — zero external cloud account needed',
  },
  'webhook-cd': {
    label: 'Cloud CD Webhook (Aliyun Flow / Tencent CODING / Vercel / GitHub Actions)',
    description: 'Sends HMAC-signed deploy requests with DEPLOY_TOKEN and captures live URL for Watchdog monitoring',
    endpointPlaceholder: 'https://api.deploy.example.com/v1/deployments',
  },
  'ssh-docker': {
    label: 'Cloud Server — Aliyun ECS / Tencent CVM / Linux (SSH + Docker + Auto HTTPS)',
    description: 'Pulls latest release tag over non-interactive SSH and executes docker compose up -d --build (auto TLS via Caddyfile when present)',
    endpointPlaceholder: 'deploy@203.0.113.10:/srv/apps/my-app',
  },
  'docker-local': {
    label: 'Local Docker Image Build & Verify',
    description: 'Executes docker build against workspace Dockerfile (falls back gracefully when Docker is unavailable)',
  },
  'eas-build': {
    label: 'Expo EAS Cloud Build & Store Submit (iOS / Android)',
    description: 'Hydrates icons/privacy manifests and dispatches eas build (with optional --auto-submit to TestFlight & Google Play)',
  },
  'wechat-miniprogram-ci': {
    label: 'WeChat Mini-Program CI (QR Preview / Auto Upload)',
    description: 'Materializes multi-page Taro/uni-app project and invokes miniprogram-ci for device QR preview or trial upload',
  },
};

const TERMINAL_BADGE_EN: Readonly<Record<string, string>> = {
  miniprogram: 'Mini-App 390px',
  '小程序 390px': 'Mini-App 390px',
  'native-ios': 'Native iOS 390px',
  '原生 iOS 390px': 'Native iOS 390px',
  'native-android': 'Native Android 390px',
  '原生 Android 390px': 'Native Android 390px',
  'mobile-cross': 'Mobile App 390px',
  '移动端 App 390px': 'Mobile App 390px',
  'hybrid-mobile': 'Hybrid App 390px',
  'Hybrid App 390px': 'Hybrid App 390px',
  desktop: 'Desktop 1280px',
  '桌面端 1280px': 'Desktop 1280px',
  web: 'Web 1280px',
  'Web 1280px': 'Web 1280px',
  api: 'API Service',
  'API 服务': 'API Service',
};

const PERF_FACTOR_EN: Readonly<Record<string, string>> = {
  'cold-start': 'Cold Start & Readiness',
  'concurrency-tail': 'Concurrency & Tail Latency',
  'overload-recovery': 'Overload Backpressure & Recovery',
  'weaknet-offline-chaos': 'Weak Network, Offline & Chaos',
  'memory-soak': 'Memory Leak & Soak Stability',
  'terminal-render-live': 'Client Render, Bundle & Watchdog',
};

const PACK_LABEL_EN: Readonly<Record<string, string>> = {
  'terminal-web': 'Web Responsive & Accessibility',
  'terminal-miniprogram': 'Mini-Program Host & Compliance',
  'terminal-mobile-app': 'Mobile App Native & Store Compliance',
  'terminal-hybrid-app': 'Hybrid WebView & JSBridge Security',
  'terminal-desktop': 'Desktop Sandbox & Anti-RCE',
  'terminal-api': 'Backend API Contract & Resilience',
  'domain-financial-ledger': 'Financial Ledger Five Laws',
  'domain-rbac-idor': 'Multi-Role RBAC & Anti-IDOR',
  'domain-public-seo': 'Public SEO & Share Metadata',
};

const STACK_NAME_EN: Readonly<Record<string, { name: string; shortName: string; tagline?: string }>> = {
  'none-mock': { name: 'No DB (Client Mock / localStorage)', shortName: 'No DB (Mock)', tagline: 'Client-side demo & static site with zero persistence overhead' },
  sqlite: { name: 'SQLite (WAL Embedded)', shortName: 'SQLite WAL', tagline: 'Single-node ACID transactions with zero external dependencies' },
  postgresql: { name: 'PostgreSQL (Production RDBMS)', shortName: 'PostgreSQL', tagline: 'Concurrent multi-node storage with composite indexes & JSONB' },
  mysql: { name: 'MySQL 8 (InnoDB · Mainstream RDBMS)', shortName: 'MySQL 8', tagline: 'Mature ecosystem with managed RDS and replication ready out of the box' },
};

const GATE_COPY_EN: Readonly<Record<string, { title: string; description: string }>> = {
  GATE_0_PRD: {
    title: 'Gate 0: Confirm PRD Scope & Stack Selection',
    description: 'Review business boundaries, roles, and chosen tech stack before architecture and UI generation.',
  },
  GATE_1_SPEC: {
    title: 'Gate 1: Approve PRD, Schema & UI Design Prototype',
    description: 'Freeze core tables, acceptance criteria, and frontend prototype (exportable to Figma) before coding begins.',
  },
  GATE_1B_TESTS: {
    title: 'Gate 1.5: Approve Task Slices & SHA-256 Test Locks',
    description: 'Review decomposed slices, scenarios, and locked acceptance tests before AI spends the main coding budget.',
  },
  GATE_2_RELEASE: {
    title: 'Gate 2: Staging Sign-off & Production Release',
    description: 'Inspect verification reports, security findings, and self-heal diffs before approving release or requesting edits.',
  },
  GATE_DESTRUCTIVE_SQL: {
    title: 'Destructive SQL Migration Intercepted',
    description: 'A potentially irreversible schema mutation was detected. Authorize explicitly or reject with a non-destructive migration plan.',
  },
  GATE_LOOP_GUARD: {
    title: 'Anti-Loop Guard Tripped',
    description: 'Self-healing paused automatically to avoid churning fixes or regressions. Review the failure signal and guide the next step.',
  },
  GATE_CIRCUIT_BREAKER: {
    title: 'Repair Circuit Breaker Tripped',
    description: 'Consecutive automated repair rounds did not converge. Provide root-cause guidance or roll back to update locked tests.',
  },
  GATE_BUDGET_EXCEEDED: {
    title: 'Run Cost Budget Threshold Reached',
    description: 'Pipeline paused at the configured cost guardrail. Approve to continue or abort to stop further spending.',
  },
  GATE_FREEZE_WINDOW: {
    title: 'Release Freeze Window Active',
    description: 'Current timestamp falls inside a configured deployment freeze window. Authorize override or hold release.',
  },
};

export function translateStageMeta<T extends { id: StageId; order: number; label: string; description: string }>(stage: T): T {
  if (!isEn.value) return stage;
  const hit = STAGE_EN[stage.id];
  return hit ? { ...stage, label: hit.label, description: hit.description } : stage;
}

export function translateProfileMeta<T extends ProfileMeta>(p: T): T {
  if (!isEn.value) return p;
  const hit = PROFILE_EN[p.id];
  return hit ? { ...p, name: hit.name, tagline: hit.tagline } : p;
}

export function translateRunnerName(runner: { id: string; name: string }): string {
  if (!isEn.value) return runner.name;
  return RUNNER_NAME_EN[runner.id] ?? runner.name;
}

export function translateMobileTarget(item: MobileTestTargetMeta): MobileTestTargetMeta {
  if (!isEn.value) return item;
  const hit = MOBILE_TARGET_EN[item.id];
  return hit ? { ...item, label: hit.label, description: hit.description, ...(hit.endpointPlaceholder ? { endpointPlaceholder: hit.endpointPlaceholder } : {}) } : item;
}

export function translateDeployTarget(item: DeployTargetMeta): DeployTargetMeta {
  if (!isEn.value) return item;
  const hit = DEPLOY_TARGET_EN[item.id];
  return hit ? { ...item, label: hit.label, description: hit.description, ...(hit.endpointPlaceholder ? { endpointPlaceholder: hit.endpointPlaceholder } : {}) } : item;
}

export function translateTerminalBadge(formFactorOrBadge?: string | null): string {
  if (!formFactorOrBadge) return isEn.value ? 'Web 1280px' : 'Web 1280px';
  if (!isEn.value) return formFactorOrBadge;
  return TERMINAL_BADGE_EN[formFactorOrBadge] ?? formFactorOrBadge;
}

export function translatePerfFactorLabel(id: string, fallback: string): string {
  if (!isEn.value) return fallback;
  return PERF_FACTOR_EN[id] ?? fallback;
}

export function translatePackLabel(id: string, fallback: string): string {
  if (!isEn.value) return fallback;
  return PACK_LABEL_EN[id] ?? fallback;
}

export function translateGateCopy(gate: { gateKey: string; title: string; description: string }): { title: string; description: string } {
  if (!isEn.value) return { title: gate.title, description: gate.description };
  const hit = GATE_COPY_EN[gate.gateKey];
  if (!hit) return { title: gate.title, description: gate.description };
  const tokenMatch = gate.title.match(/\(([^)]+)\)/);
  const title = tokenMatch?.[1] && !hit.title.includes(tokenMatch[1]) ? `${hit.title} (${tokenMatch[1]})` : hit.title;
  return { title, description: hit.description };
}

const WATCHDOG_STATE_EN: Readonly<Record<string, string>> = {
  healthy: 'Healthy',
  degraded: 'Degraded',
  failing: 'Failing',
  unknown: 'Pending',
};

const WATCHDOG_STATE_ZH: Readonly<Record<string, string>> = {
  healthy: '健康',
  degraded: '亚健康',
  failing: '异常',
  unknown: '待探测',
};

export function translateActorName(
  actorOrUser?: string | { id?: string; displayName?: string; authMode?: string } | null,
): string {
  if (!actorOrUser) return isEn.value ? 'Local Admin' : '本地管理员';
  if (typeof actorOrUser === 'string') {
    if (isEn.value && (actorOrUser === '本地管理员' || actorOrUser === 'local-operator' || actorOrUser === 'local-admin')) {
      return 'Local Admin';
    }
    if (!isEn.value && (actorOrUser === 'local-operator' || actorOrUser === 'local-admin')) {
      return '本地管理员';
    }
    return actorOrUser;
  }
  const name = actorOrUser.displayName?.trim();
  const isDefaultLocal = actorOrUser.authMode === 'local'
    || actorOrUser.id === 'local-operator'
    || actorOrUser.id === 'local-admin'
    || !name
    || name === '本地管理员';
  if (isDefaultLocal && (!name || name === '本地管理员')) {
    return isEn.value ? 'Local Admin' : '本地管理员';
  }
  return name ?? (isEn.value ? 'Local Admin' : '本地管理员');
}

export function translateWatchdogState(state?: string | null): string {
  if (!state) return isEn.value ? 'Pending' : '待探测';
  return isEn.value
    ? (WATCHDOG_STATE_EN[state] ?? state)
    : (WATCHDOG_STATE_ZH[state] ?? state);
}

export function translateStackOption(
  opt: {
    id: string;
    name: string;
    shortName: string;
    tagline?: string;
    moduleLayout?: string;
    usesBuiltinUiKit?: boolean;
    requiresBuild?: boolean;
  },
  category?: 'fe' | 'be' | 'db' | 'ui' | 'css',
): { name: string; shortName: string; tagline: string; moduleLayout: string } {
  if (!isEn.value) {
    return {
      name: opt.name,
      shortName: opt.shortName,
      tagline: opt.tagline ?? '',
      moduleLayout: opt.moduleLayout ?? '',
    };
  }
  const hit = lookupStackEntryEn(opt, category) ?? STACK_NAME_EN[opt.id];
  if (hit) {
    const ml = 'moduleLayout' in hit && typeof hit.moduleLayout === 'string' && hit.moduleLayout
      ? hit.moduleLayout
      : translateStackCatalogText(opt.moduleLayout ?? '');
    return {
      name: hit.name,
      shortName: hit.shortName,
      tagline: hit.tagline ?? translateStackCatalogText(opt.tagline ?? ''),
      moduleLayout: ml,
    };
  }
  return {
    name: translateStackCatalogText(opt.name),
    shortName: translateStackCatalogText(opt.shortName),
    tagline: translateStackCatalogText(opt.tagline ?? ''),
    moduleLayout: translateStackCatalogText(opt.moduleLayout ?? ''),
  };
}

export function translateStackCatalogText(text: string): string {
  if (!isEn.value || !text) return text;
  if (!/[\u4e00-\u9fff]/.test(text)) return text;
  const replacements: readonly [RegExp, string][] = [
    [/纯前端演示与静态站，零持久化运维负担/g, 'Client-side demo & static site with zero persistence overhead'],
    [/单机高可靠\s*ACID\s*事务、零外部依赖立即可跑/g, 'Single-node ACID transactions with zero external dependencies'],
    [/多节点并发、复杂索引与\s*JSONB\s*扩展能力/g, 'Concurrent multi-node storage with composite indexes & JSONB'],
    [/无数据库（客户端\s*Mock\s*\/\s*localStorage）/g, 'No DB (Client Mock / localStorage)'],
    [/无\s*DB\s*\(Mock\)/g, 'No DB (Mock)'],
    [/（默认）/g, ' (Default)'],
    [/（可选）/g, ' (Optional)'],
    [/（推荐）/g, ' (Recommended)'],
    [/（零运维嵌入式）/g, ' (Embedded)'],
    [/（生产级关系数据库）/g, ' (Production RDBMS)'],
    [/模块化/g, 'modular'],
    [/原生/g, 'Native'],
    [/零依赖/g, 'zero-dependency'],
    [/单文件/g, 'single-file'],
    [/组件库/g, 'UI kit'],
    [/图标/g, 'icons'],
    [/样式/g, 'styling'],
    [/跨端/g, 'cross-platform'],
    [/小程序/g, 'Mini-Program'],
    [/桌面端/g, 'Desktop'],
    [/全栈/g, 'Full-stack'],
    [/后端/g, 'Backend'],
    [/前端/g, 'Frontend'],
    [/数据库/g, 'Database'],
    [/高并发/g, 'high-concurrency'],
    [/轻量化?/g, 'lightweight'],
    [/企业级/g, 'enterprise'],
    [/响应式/g, 'responsive'],
    [/高性能/g, 'high-performance'],
  ];
  let out = text;
  for (const [re, rep] of replacements) out = out.replace(re, rep);
  return out;
}
