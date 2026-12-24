/**
 * Isomorphic Red-Light Fork Detector & Auto-Assumptions Engine.
 * Browser- and Node-safe (zero `node:*` imports) shared by CreateProjectModal and S1–S2 pipeline.
 */
import type { TargetType } from '../types.js';
import type { StackPreferences } from './framework-catalog.js';

export interface RequirementForkOption {
  id: string;
  labelZh: string;
  labelEn: string;
  specDirective: string;
  recommended?: boolean;
}

export interface RequirementForkQuestion {
  id: 'carrier' | 'data_ownership' | 'security_money' | 'external_payment';
  titleZh: string;
  titleEn: string;
  reasonZh: string;
  reasonEn: string;
  options: RequirementForkOption[];
  defaultOptionId: string;
}

export interface RequirementForkAssessment {
  level: 'green' | 'red';
  forks: RequirementForkQuestion[];
  defaultAssumptionsZh: string[];
  defaultAssumptionsEn: string[];
}

export function assessRequirementForks(params: {
  requirement: string;
  requestedProfileId?: string;
  targetType?: TargetType;
  stackPreferences?: StackPreferences | null;
}): RequirementForkAssessment {
  const { requirement, requestedProfileId, targetType, stackPreferences } = params;
  const clean = requirement.trim();
  const lower = clean.toLowerCase();

  const defaultAssumptionsZh = targetType === 'api'
    ? [
        '列表接口默认按时间倒序分页（默认 20 条，单页上限 200 条）',
        '统一结构化 JSON 错误响应与业务错误码，严禁透传内部堆栈',
        '核心写操作启用参数强校验与幂等防重保护',
      ]
    : [
        '列表默认按时间倒序分页（每页 20 条，上限 200 条）',
        '全状态反馈自动补齐：正常态、空态、加载态、报错/断网态',
        '金额与关键数值默认保留 2 位小数并做非负与长度校验',
        '常规报错返回可读提示，不透传技术堆栈',
      ];
  const defaultAssumptionsEn = targetType === 'api'
    ? [
        'List endpoints paginate newest-first (default 20, max 200 per page)',
        'Structured JSON error envelope with business codes (no stack leaks)',
        'Strict schema validation and idempotency guards on core writes',
      ]
    : [
        'Lists paginate newest-first (20/page default, 200 max)',
        '4-state UI feedback included: normal, empty, loading, error/offline',
        'Money/key decimals formatted to 2 places with non-negative checks',
        'Human-readable validation errors without exposing stack traces',
      ];

  if (clean.length < 6) {
    return { level: 'green', forks: [], defaultAssumptionsZh, defaultAssumptionsEn };
  }

  const forks: RequirementForkQuestion[] = [];

  // 1. Carrier fork: ambiguous generic software noun with no platform specified
  const hasExplicitProfile = Boolean(requestedProfileId && requestedProfileId !== 'auto');
  const hasExplicitFe = Boolean(stackPreferences?.frontendFramework && stackPreferences.frontendFramework !== 'auto');
  const hasGenericNoun = /软件|工具|系统|应用|产品|助手|\bapp\b/i.test(lower);
  const hasCarrier = /\bweb\b|网站|官网|网页|页面|站点|小程序|mini[\s-]?program|taro|uni-?app|手机|移动端|ios|android|flutter|桌面|desktop|tauri|electron|\bapi\b|后端服务|接口服务/i.test(lower);
  if (!hasExplicitProfile && !hasExplicitFe && hasGenericNoun && !hasCarrier) {
    forks.push({
      id: 'carrier',
      titleZh: '运行载体',
      titleEn: 'Target Platform',
      reasonZh: '不同载体底层技术栈差异不可逆，猜错需推倒重来',
      reasonEn: 'Platform choice shapes the entire stack and cannot be swapped cheaply later.',
      defaultOptionId: 'web',
      options: [
        { id: 'web', labelZh: 'Web 应用（浏览器即开）', labelEn: 'Web App (Browser)', specDirective: '[架构确认 · 载体: Web 应用]', recommended: true },
        { id: 'mobile', labelZh: '移动端 App / 小程序', labelEn: 'Mobile / Mini-Program', specDirective: '[架构确认 · 载体: 移动端 App]' },
        { id: 'desktop', labelZh: '桌面客户端 (Tauri)', labelEn: 'Desktop (Tauri)', specDirective: '[架构确认 · 载体: 桌面客户端 Tauri]' },
      ],
    });
  }

  // 2. Data ownership fork: local-first instant use vs accounts + cloud sync
  const isApiOnly = requestedProfileId === 'api-service' || targetType === 'api';
  const isStaticShowcase = stackPreferences?.backendFramework === 'static-mock'
    || /纯前端|静态页|官网|展示站|落地页|landing|showcase|static\s*only|no\s*backend|不要后端|无后端/i.test(lower);
  const hasDataOwnership = /本地|离线|免登录|单机|local[\s-]?first|offline|localstorage|登录|注册|账号|多端同步|云同步|云端|团队|协作|多租户|权限|\brbac\b|\bauth\b|login|sync|saas/i.test(lower);
  if (!isApiOnly && !isStaticShowcase && !hasDataOwnership) {
    forks.push({
      id: 'data_ownership',
      titleZh: '数据与登录模式',
      titleEn: 'Data & Auth Mode',
      reasonZh: '决定是否引入账号鉴权、多租户隔离与云同步表结构',
      reasonEn: 'Determines whether auth, multi-tenant isolation, and sync tables are required.',
      defaultOptionId: 'local-first',
      options: [
        { id: 'local-first', labelZh: '免登录即开即用（本地/单机）', labelEn: 'No-login instant (Local)', specDirective: '[架构确认 · 数据归属: 免登录即开即用，单机持久化]', recommended: true },
        { id: 'cloud-sync', labelZh: '账号登录 + 云端多端同步', labelEn: 'Accounts + Cloud Sync', specDirective: '[架构确认 · 数据归属: 账号登录与云端多端同步，需完整鉴权与数据隔离]' },
      ],
    });
  }

  // 3. Security & money tier fork for financial / wallet apps
  const isWalletOrFinance = /钱包|交易所|交易平台|金融|借贷|证券|wallet|exchange|trading/i.test(lower);
  const hasSecurityTierClarified = /非托管|自托管|助记词|端侧私钥|non[- ]?custodial|mnemonic|中心化|centralized|演示|沙箱|模拟|mock|demo|纯前端/i.test(lower);
  if (isWalletOrFinance && !hasSecurityTierClarified) {
    forks.push({
      id: 'security_money',
      titleZh: '安全与托管分级',
      titleEn: 'Security & Custody Tier',
      reasonZh: '决定是否需要端侧私钥零化 Rust 核心或服务端双录账本',
      reasonEn: 'Decides whether client-side Rust key zeroization or a server ledger is required.',
      defaultOptionId: 'centralized',
      options: [
        { id: 'centralized', labelZh: '中心化（账本风控在后端）', labelEn: 'Centralized (Server Ledger)', specDirective: '[架构确认 · 安全分级: 中心化金融架构，账本与风控全放后端]', recommended: true },
        { id: 'non-custodial', labelZh: '非托管（端侧私钥 + Rust 核心）', labelEn: 'Non-Custodial (Rust Core)', specDirective: '[架构确认 · 安全分级: 非托管钱包，端侧私钥助记词 + Rust 零化核心]' },
        { id: 'demo', labelZh: '纯交互演示（模拟数据）', labelEn: 'Interactive Demo Only', specDirective: '[架构确认 · 安全分级: 纯演示版，仅模拟数据无真实资金]' },
      ],
    });
  }

  // 4. External payment fork for commerce / subscription apps
  const isCommerce = /商城|电商|售票|预约|订阅|付费|收银|shop|store|ecommerce|subscription/i.test(lower);
  const hasPaymentClarified = /模拟|演示|不接支付|免支付|mock|demo|微信支付|支付宝|stripe|paypal|真实支付|支付网关/i.test(lower);
  if (isCommerce && !hasPaymentClarified) {
    forks.push({
      id: 'external_payment',
      titleZh: '支付接入边界',
      titleEn: 'Payment Scope',
      reasonZh: '决定是否预留真实支付回调验签与外部网关环境变量',
      reasonEn: 'Decides whether webhook signing and gateway credentials are needed in MVP.',
      defaultOptionId: 'simulated',
      options: [
        { id: 'simulated', labelZh: '轻量模拟下单（免配三方支付）', labelEn: 'Simulated Checkout (MVP)', specDirective: '[架构确认 · 支付边界: 模拟下单状态闭环，暂不接入真实第三方支付网关]', recommended: true },
        { id: 'real-gateway', labelZh: '预留真实支付网关与回调', labelEn: 'Real Payment Gateway Hooks', specDirective: '[架构确认 · 支付边界: 预留真实支付网关对接与幂等回调验签]' },
      ],
    });
  }

  const capped = forks.slice(0, 3);
  return {
    level: capped.length > 0 ? 'red' : 'green',
    forks: capped,
    defaultAssumptionsZh,
    defaultAssumptionsEn,
  };
}

export function formatSelectedForkDirectives(
  assessment: RequirementForkAssessment,
  selections: Record<string, string>
): string {
  if (!assessment.forks.length) return '';
  const directives: string[] = [];
  for (const fork of assessment.forks) {
    const pickedId = selections[fork.id] ?? fork.defaultOptionId;
    const opt = fork.options.find((o) => o.id === pickedId) ?? fork.options.find((o) => o.id === fork.defaultOptionId) ?? fork.options[0];
    if (opt?.specDirective) directives.push(opt.specDirective);
  }
  return directives.join(' ');
}
