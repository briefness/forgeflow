import fs from 'node:fs';
import path from 'node:path';
import { resolveFrameworkPlan, type FrontendFrameworkId, type StackPreferences } from '../profiles/framework-catalog.js';
import { inferTerminalFormFactor, type TerminalFormFactor } from '../profiles/terminal-standards.js';
import { collectWorkspaceSqlText } from './sql-discovery.js';
import type { StressTestTier, TargetType, VerificationPackId, VerificationPolicyConfig } from '../types.js';

export interface VerificationPackDecision {
  id: VerificationPackId;
  label: string;
  active: boolean;
  source: 'terminal' | 'auto_detected' | 'forced_on' | 'forced_off' | 'skipped';
  reason: string;
}

export interface ResolvedVerificationPlan {
  terminalFormFactor: TerminalFormFactor;
  frontendFramework: Exclude<FrontendFrameworkId, 'auto'>;
  isStaticMockOnly: boolean;
  stressTier: Exclude<StressTestTier, 'auto'>;
  stressReason: string;
  activePackIds: VerificationPackId[];
  skippedPackIds: VerificationPackId[];
  packs: VerificationPackDecision[];
}

const VALID_STRESS_TIERS = new Set<StressTestTier>(['auto', 'fast', 'standard', 'deep']);
const VALID_PACK_IDS = new Set<VerificationPackId>([
  'terminal-web',
  'terminal-miniprogram',
  'terminal-mobile-app',
  'terminal-hybrid-app',
  'terminal-desktop',
  'terminal-api',
  'domain-financial-ledger',
  'domain-rbac-idor',
  'domain-public-seo',
]);

const PACK_LABELS: Record<VerificationPackId, string> = {
  'terminal-web': 'Web 端验收包',
  'terminal-miniprogram': '小程序端验收包',
  'terminal-mobile-app': '移动端 App 验收包',
  'terminal-hybrid-app': '混合开发 App (Hybrid) 验收包',
  'terminal-desktop': '桌面客户端 (Electron/Tauri) 验收包',
  'terminal-api': '纯 API 微服务验收包',
  'domain-financial-ledger': '金融资金账本五铁律包',
  'domain-rbac-idor': '多角色鉴权与防越权 IDOR 包',
  'domain-public-seo': '公网站点 SEO 与元数据验收包',
};

export function normalizeVerificationPolicy(raw?: VerificationPolicyConfig | null): VerificationPolicyConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const stressTier = typeof raw.stressTier === 'string' && VALID_STRESS_TIERS.has(raw.stressTier as StressTestTier)
    ? (raw.stressTier as StressTestTier)
    : undefined;
  const cleanPacks = (arr: unknown): VerificationPackId[] =>
    Array.isArray(arr) ? [...new Set(arr.filter((v): v is VerificationPackId => typeof v === 'string' && VALID_PACK_IDS.has(v as VerificationPackId)))] : [];
  const forceEnablePacks = cleanPacks(raw.forceEnablePacks);
  const forceSkipPacks = cleanPacks(raw.forceSkipPacks).filter((id) => !forceEnablePacks.includes(id));
  if ((!stressTier || stressTier === 'auto') && !forceEnablePacks.length && !forceSkipPacks.length) return null;
  return {
    ...(stressTier ? { stressTier } : {}),
    ...(forceEnablePacks.length ? { forceEnablePacks } : {}),
    ...(forceSkipPacks.length ? { forceSkipPacks } : {}),
  };
}

function readOpt(ws: string, rel: string, maxChars = 12_000): string {
  const abs = path.join(ws, rel);
  if (!fs.existsSync(abs)) return '';
  try { return fs.readFileSync(abs, 'utf8').slice(0, maxChars); } catch { return ''; }
}

function collectServerSnippets(ws: string): string {
  const out: string[] = [];
  const seen = new Set<string>();
  const pushFile = (abs: string) => {
    const resolved = path.resolve(abs);
    if (seen.has(resolved) || !fs.existsSync(resolved)) return;
    seen.add(resolved);
    try { out.push(fs.readFileSync(resolved, 'utf8').slice(0, 16_000)); } catch { /* ignore */ }
  };
  for (const rel of ['src/server.mjs', 'src/service.mjs', 'backend/src/api.mjs', 'src/domain.mjs', 'backend/src/store.mjs', 'src/routes.mjs', 'src/app.ts', 'src/index.ts']) {
    pushFile(path.join(ws, rel));
  }
  for (const dir of ['src', 'backend/src']) {
    const absDir = path.join(ws, dir);
    if (!fs.existsSync(absDir)) continue;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries.slice(0, 16)) {
      if (out.length >= 24) break;
      if (e.isFile() && /\.(?:mjs|js|ts)$/.test(e.name)) pushFile(path.join(absDir, e.name));
    }
  }
  return out.join('\n');
}

function hasAnyFile(ws: string, rels: string[]): boolean {
  return rels.some((r) => fs.existsSync(path.join(ws, r)));
}

function detectTerminalPack(formFactor: TerminalFormFactor, ws: string): VerificationPackId {
  if (hasAnyFile(ws, ['capacitor.config.ts', 'capacitor.config.js', 'capacitor.config.json'])) return 'terminal-hybrid-app';
  if (hasAnyFile(ws, ['src-tauri/tauri.conf.json', 'electron/main.ts', 'electron/main.js', 'electron/main.cjs'])) return 'terminal-desktop';
  if (hasAnyFile(ws, ['project.config.json', 'src/pages.json', 'src/app.config.ts'])) return 'terminal-miniprogram';
  if (formFactor === 'miniprogram') return 'terminal-miniprogram';
  if (formFactor === 'hybrid-mobile') return 'terminal-hybrid-app';
  if (formFactor === 'desktop') return 'terminal-desktop';
  if (formFactor === 'api') return 'terminal-api';
  if (formFactor === 'mobile-cross' || formFactor === 'native-ios' || formFactor === 'native-android') return 'terminal-mobile-app';
  return 'terminal-web';
}

function stripNegatedClauses(text: string): string {
  const negatedRe = /(?:不建设|不提供|不设登录墙|不包含|不含|不涉及|不支持|不做|不接入|禁止提供|禁止接入|无真实|非真实|无托管|无交易|无支付|仅作展示|仅展示|示例数据|不构成|后续再做|后续再考虑|若后续|二期再|does\s+not\s+(?:provide|include|support|process|offer)|no\s+real\s+(?:money|funds|payment|trading|custody)|without\s+(?:real\s+)?(?:payment|trading|custody)|non-goals|out\s+of\s+scope)/i;
  return text
    .split(/[\n。！？!?；;]/)
    .filter((clause) => !negatedRe.test(clause))
    .join('\n');
}

export function detectWorkspaceMobileFramework(workspacePath: string): FrontendFrameworkId | null {
  if (
    fs.existsSync(path.join(workspacePath, 'pubspec.yaml')) ||
    fs.existsSync(path.join(workspacePath, 'lib/main.dart'))
  ) {
    return 'flutter-mobile';
  }
  const appPkg = readOpt(workspacePath, 'app/package.json', 4000);
  const rootPkg = readOpt(workspacePath, 'package.json', 4000);
  const hasExpoOrRnPkg = /"(?:expo|react-native)"\s*:/.test(appPkg) || /"(?:expo|react-native)"\s*:/.test(rootPkg);
  const hasExpoEntry =
    fs.existsSync(path.join(workspacePath, 'app/App.tsx')) ||
    fs.existsSync(path.join(workspacePath, 'app/App.js')) ||
    fs.existsSync(path.join(workspacePath, 'app/app.json'));
  if (hasExpoOrRnPkg || hasExpoEntry) {
    return 'expo-rn';
  }
  if (['capacitor.config.ts', 'capacitor.config.js', 'capacitor.config.json'].some((f) => fs.existsSync(path.join(workspacePath, f)))) {
    return 'capacitor-hybrid';
  }
  if (
    fs.existsSync(path.join(workspacePath, 'Package.swift')) ||
    (fs.existsSync(workspacePath) && fs.readdirSync(workspacePath).some((n) => n.endsWith('.xcodeproj')))
  ) {
    return 'ios-swiftui';
  }
  if (
    fs.existsSync(path.join(workspacePath, 'app/src/main/AndroidManifest.xml')) ||
    fs.existsSync(path.join(workspacePath, 'app/build.gradle.kts'))
  ) {
    return 'android-compose';
  }
  return null;
}

export function resolveVerificationPlan(
  workspacePath: string,
  options?: {
    targetType?: TargetType;
    terminalFormFactor?: TerminalFormFactor;
    requirement?: string;
    stackPreferences?: StackPreferences | null;
    verificationPolicy?: VerificationPolicyConfig | null;
  }
): ResolvedVerificationPlan {
  const policy = normalizeVerificationPolicy(options?.verificationPolicy);
  const forceOn = new Set<VerificationPackId>(policy?.forceEnablePacks ?? []);
  const forceOff = new Set<VerificationPackId>(policy?.forceSkipPacks ?? []);

  const stackJsonRaw = readOpt(workspacePath, '.pipeline/stack.json', 4000);
  let stackJson: { frontendFramework?: string; backendFramework?: string; targetType?: TargetType } = {};
  if (stackJsonRaw) { try { stackJson = JSON.parse(stackJsonRaw); } catch { /* ignore */ } }

  const rawPrdText = readOpt(workspacePath, '.pipeline/01-prd.md', 8000);
  // Strip Non-Goals / Restrained boundaries so negations like "不接入资金支付网关" never trigger false positives
  const prdText = rawPrdText.replace(/##\s*(?:首期克制边界|Restrained Non-Goals|Non-Goals)[\s\S]*?(?=\n##\s|$)/gi, '').trim();
  const specText = readOpt(workspacePath, '.pipeline/02-spec.md', 8000);
  const reqText = `${options?.requirement ?? ''}\n${prdText}`.trim();
  const userReqText = (options?.requirement ?? '').trim() || prdText;
  const targetType: TargetType = options?.targetType ?? stackJson.targetType ?? 'web';

  const explicitFe = options?.stackPreferences?.frontendFramework && options.stackPreferences.frontendFramework !== 'auto'
    ? options.stackPreferences.frontendFramework
    : undefined;
  const detectedMobileFw = targetType === 'mobile' && !explicitFe
    ? detectWorkspaceMobileFramework(workspacePath)
    : null;
  const fwPlan = resolveFrameworkPlan({
    requirement: reqText,
    targetType,
    preferences: explicitFe
      ? options?.stackPreferences
      : detectedMobileFw
        ? {
            ...(options?.stackPreferences ?? {}),
            frontendFramework: detectedMobileFw,
            backendFramework: options?.stackPreferences?.backendFramework ?? (stackJson.backendFramework as StackPreferences['backendFramework']),
          }
        : options?.stackPreferences ?? (
            stackJson.frontendFramework || stackJson.backendFramework
              ? {
                  frontendFramework: stackJson.frontendFramework as FrontendFrameworkId | undefined,
                  backendFramework: stackJson.backendFramework as StackPreferences['backendFramework'],
                }
              : null
          ),
  });

  const terminalFormFactor = options?.terminalFormFactor ?? inferTerminalFormFactor({
    requirement: reqText,
    targetType,
    frontendFramework: fwPlan.frontend.id,
  });

  const sqlText = collectWorkspaceSqlText(workspacePath);
  const serverText = collectServerSnippets(workspacePath);
  const hasMutatingBackend = /\b(?:POST|PUT|PATCH|DELETE)\b/.test(serverText) && /\/api\/(?!health\b)/.test(serverText);
  const hasDomainSql = /\bCREATE\s+TABLE\b/i.test(sqlText);
  const declaredStatic = stackJson.backendFramework === 'static-mock' || fwPlan.isStaticMockOnly;
  const isStaticMockOnly = declaredStatic && !hasMutatingBackend;

  const terminalPack = detectTerminalPack(terminalFormFactor, workspacePath);
  const decisions: VerificationPackDecision[] = [];

  const allTerminalIds: VerificationPackId[] = [
    'terminal-web', 'terminal-miniprogram', 'terminal-mobile-app', 'terminal-hybrid-app', 'terminal-desktop', 'terminal-api',
  ];
  for (const id of allTerminalIds) {
    if (forceOff.has(id)) {
      decisions.push({ id, label: PACK_LABELS[id], active: false, source: 'forced_off', reason: '项目配置已手动跳过该终端包' });
    } else if (id === terminalPack) {
      decisions.push({ id, label: PACK_LABELS[id], active: true, source: 'terminal', reason: `匹配当前项目目标端形态（${terminalFormFactor}）` });
    } else if (forceOn.has(id)) {
      decisions.push({ id, label: PACK_LABELS[id], active: true, source: 'forced_on', reason: '项目配置已强制开启该终端包' });
    }
  }

  // Domain Risk Pack 1: Financial & Ledger Integrity
  const hasFinancialSql = /\bCREATE\s+TABLE\b[^;]*\b(?:wallets?|ledger_entries|ledger|journal_entries|payments?|withdrawals?|transfers?|settlements?|account_entries|invoices?)\b/i.test(sqlText)
    || /\b(?:balance_cents|amount_cents|available_balance|frozen_balance|fee_cents|satoshi|wei)\b/i.test(sqlText)
    || (/\bCREATE\s+TABLE\b[^;]*\b(?:orders?|accounts?)\b/i.test(sqlText) && /\b(?:balance|amount|price|fee|total)\b/i.test(sqlText));
  const mockNegated = !hasFinancialSql && /无真实资金|仅展示|纯前端\s*mock|无后端|不建设[^。\n]{0,40}(?:交易所|撮合|支付结算|钱包托管)|不提供真实交易|无托管\s*\/\s*无交易/i.test(`${reqText}\n${specText}`);
  const affirmativeFinText = stripNegatedClauses(`${reqText}\n${specText}`);
  const hasFinancialReq = !mockNegated && /支付结算|转账|提现|充值|账本|复式记账|钱包余额|撮合交易|清结算|收银台|计费扣款|\bledger\b|\bwallet\s+balance\b|\bpayment\s+settlement\b|\bdouble[\s-]?entry\b/i.test(affirmativeFinText);
  const finAuto = !isStaticMockOnly && (hasFinancialSql || hasFinancialReq);
  decisions.push(
    forceOff.has('domain-financial-ledger')
      ? { id: 'domain-financial-ledger', label: PACK_LABELS['domain-financial-ledger'], active: false, source: 'forced_off', reason: '项目配置已手动跳过' }
      : forceOn.has('domain-financial-ledger')
        ? { id: 'domain-financial-ledger', label: PACK_LABELS['domain-financial-ledger'], active: true, source: 'forced_on', reason: '项目配置强制开启资金账本五铁律' }
        : finAuto
          ? { id: 'domain-financial-ledger', label: PACK_LABELS['domain-financial-ledger'], active: true, source: 'auto_detected', reason: hasFinancialSql ? '检测到资金/账本/余额表结构' : '需求涉及真实支付、转账、提现或账本结算' }
          : { id: 'domain-financial-ledger', label: PACK_LABELS['domain-financial-ledger'], active: false, source: 'skipped', reason: isStaticMockOnly ? '纯前端 Mock 展示项目，无真实资金服务' : '未检测到资金账户、账本或真实交易逻辑' }
  );

  // Domain Risk Pack 2: Multi-Tenant RBAC & IDOR
  const hasAuthSql = /\bCREATE\s+TABLE\b[^;]*\b(?:users?|roles?|tenants?|memberships?|organizations?)\b/i.test(sqlText)
    || /\b(?:user_id|owner_id|tenant_id|org_id)\b/i.test(sqlText);
  const hasAuthRoutes = /\/api\/(?:v\d+\/)?(?:auth|login|register)\b|\b(?:req|request)\.headers(?:\[['"]authorization['"]\]|\.authorization)\b|\b(?:requireAuth|verifyJwt|authenticateRequest|getCurrentUser)\b/i.test(serverText);
  const hasAuthReq = /多租户|角色权限|\brbac\b|多角色|权限隔离|子账号|\bmulti[\s-]?tenant\b/i.test(stripNegatedClauses(reqText));
  const rbacAuto = !isStaticMockOnly && (hasAuthSql || hasAuthRoutes || hasAuthReq);
  decisions.push(
    forceOff.has('domain-rbac-idor')
      ? { id: 'domain-rbac-idor', label: PACK_LABELS['domain-rbac-idor'], active: false, source: 'forced_off', reason: '项目配置已手动跳过' }
      : forceOn.has('domain-rbac-idor')
        ? { id: 'domain-rbac-idor', label: PACK_LABELS['domain-rbac-idor'], active: true, source: 'forced_on', reason: '项目配置强制开启多角色越权 IDOR 渗透' }
        : rbacAuto
          ? { id: 'domain-rbac-idor', label: PACK_LABELS['domain-rbac-idor'], active: true, source: 'auto_detected', reason: hasAuthSql ? '检测到多用户/租户或归属权字段' : hasAuthRoutes ? '检测到认证路由或鉴权中间件' : '需求声明多角色权限隔离' }
          : { id: 'domain-rbac-idor', label: PACK_LABELS['domain-rbac-idor'], active: false, source: 'skipped', reason: isStaticMockOnly ? '纯前端 Mock 展示项目，无后端鉴权接口' : '未检测到多用户/租户归属权模型' }
  );

  // Domain Risk Pack 3: Public Marketing SEO
  const isWebActive = terminalPack === 'terminal-web' && !forceOff.has('terminal-web');
  const seoAuto = isWebActive && /官网|落地页|品牌站|营销站|门户|博客|文档站|\blanding\s*page\b|\bmarketing\b|\bseo\b/i.test(reqText);
  decisions.push(
    forceOff.has('domain-public-seo')
      ? { id: 'domain-public-seo', label: PACK_LABELS['domain-public-seo'], active: false, source: 'forced_off', reason: '项目配置已手动跳过' }
      : forceOn.has('domain-public-seo')
        ? { id: 'domain-public-seo', label: PACK_LABELS['domain-public-seo'], active: true, source: 'forced_on', reason: '项目配置强制开启公网 SEO 元数据验收' }
        : seoAuto
          ? { id: 'domain-public-seo', label: PACK_LABELS['domain-public-seo'], active: true, source: 'auto_detected', reason: '公开品牌官网/落地页/博客/文档站需基础 SEO 与分享元信息' }
          : { id: 'domain-public-seo', label: PACK_LABELS['domain-public-seo'], active: false, source: 'skipped', reason: !isWebActive ? '非 Web 端项目，无需网页 SEO 校验' : '内部工作台/应用型工具，跳过营销 SEO 校验' }
  );

  const activePackIds = decisions.filter((d) => d.active).map((d) => d.id);
  const skippedPackIds = decisions.filter((d) => !d.active).map((d) => d.id);

  let stressTier: Exclude<StressTestTier, 'auto'>;
  let stressReason: string;
  if (policy?.stressTier && policy.stressTier !== 'auto') {
    stressTier = policy.stressTier;
    stressReason = `项目配置显式指定 ${stressTier.toUpperCase()} 压测档位`;
  } else if (isStaticMockOnly) {
    stressTier = 'fast';
    stressReason = '纯前端 Mock/静态站，执行 Fast 并发冒烟与热点缓存读验证';
  } else if (
    activePackIds.includes('domain-financial-ledger')
    || activePackIds.includes('terminal-api')
    || /高并发|秒杀|撮合|高吞吐|低延迟网关|压力测试|压测|high[\s-]?concurrency|throughput/i.test(userReqText)
  ) {
    stressTier = 'standard';
    stressReason = activePackIds.includes('domain-financial-ledger')
      ? '涉资金/交易项目自动升档 Standard（阶梯增压 + 429 限流自愈 + 内存泄漏采样）'
      : activePackIds.includes('terminal-api')
        ? '纯 API 服务自动升档 Standard（阶梯增压 + 429 限流自愈 + 内存泄漏采样）'
        : '需求含高并发/吞吐要求，自动升档 Standard 压测';
  } else {
    stressTier = 'fast';
    stressReason = hasDomainSql ? '常规业务应用，默认执行 Fast（30 并发冒烟 + 热点锁竞争）' : '轻量应用默认执行 Fast 并发冒烟';
  }

  return {
    terminalFormFactor,
    frontendFramework: fwPlan.frontend.id,
    isStaticMockOnly,
    stressTier,
    stressReason,
    activePackIds,
    skippedPackIds,
    packs: decisions,
  };
}
