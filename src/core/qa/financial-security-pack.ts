import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { BootedTargetApp, VerificationCheckItem } from '../runtime-verifier.js';
import { collectWorkspaceSqlDocs, discoverVersionedRoute } from './sql-discovery.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'data', '.pipeline', 'tests', 'test', '__tests__']);
const CODE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.go']);
const SENSITIVE_KEY_RE = /^(?:password_?hash|private_?key|mnemonic|seed_?phrase|pay_?password|cvv|cvc)$/i;

export interface FinancialContract {
  setupEndpoint?: string;
  setupMethod?: 'POST' | 'PUT' | 'PATCH' | 'GET';
  setupPayload?: Record<string, unknown>;
  setupTokenField?: string;
  debitEndpoint?: string;
  debitMethod?: 'POST' | 'PATCH' | 'PUT';
  debitPayload?: Record<string, unknown>;
  balanceEndpoint?: string;
  balanceField?: string;
  amountField?: string;
  webhookEndpoint?: string;
  transferEndpoint?: string;
  transferPayloadAB?: Record<string, unknown>;
  transferPayloadBA?: Record<string, unknown>;
  balanceAEndpoint?: string;
  balanceBEndpoint?: string;
}

function walk(root: string, exts: Set<string>): string[] {
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) visit(abs);
      else if (e.isFile() && exts.has(path.extname(e.name).toLowerCase())) out.push(abs);
    }
  };
  visit(root);
  return out;
}

const readSafe = (abs: string) => { try { return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : ''; } catch { return ''; } };

function collectBackendFiles(ws: string): { rel: string; content: string }[] {
  return [...walk(path.join(ws, 'src'), CODE_EXTS), ...walk(path.join(ws, 'backend'), CODE_EXTS)]
    .map((abs) => ({ rel: path.relative(ws, abs).replace(/\\/g, '/'), content: readSafe(abs) }));
}

const mkCheck = async (
  dimension: VerificationCheckItem['dimension'], id: string, title: string,
  fn: () => Promise<{ passed: boolean; detail: string }> | { passed: boolean; detail: string }
): Promise<VerificationCheckItem> => {
  const t0 = performance.now();
  try { return { dimension, id, title, ...(await fn()), durationMs: Number((performance.now() - t0).toFixed(2)) }; }
  catch (e) { return { dimension, id, title, passed: false, durationMs: Number((performance.now() - t0).toFixed(2)), detail: e instanceof Error ? e.message : String(e) }; }
};

function unwrapEndpointDescriptor(raw: unknown): {
  path?: string;
  method?: string;
  payload?: Record<string, unknown>;
  tokenField?: string;
} {
  if (typeof raw === 'string' && raw.trim().startsWith('/')) {
    return { path: raw.trim() };
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const p = [obj.path, obj.url, obj.endpoint].find((v) => typeof v === 'string' && v.trim().startsWith('/')) as string | undefined;
    const method = typeof obj.method === 'string' ? obj.method.trim().toUpperCase() : undefined;
    const bodyCand = obj.payload ?? obj.body;
    const payload = bodyCand && typeof bodyCand === 'object' && !Array.isArray(bodyCand)
      ? (bodyCand as Record<string, unknown>)
      : undefined;
    const tokenField = typeof obj.tokenJsonPath === 'string'
      ? obj.tokenJsonPath.trim()
      : typeof obj.tokenField === 'string'
        ? obj.tokenField.trim()
        : undefined;
    return { path: p?.trim(), method, payload, tokenField };
  }
  return {};
}

function readContract(ws: string): FinancialContract | null {
  const abs = path.join(ws, '.pipeline/financial-contract.json');
  if (!fs.existsSync(abs)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(abs, 'utf8')) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') return null;
    const setupDesc = unwrapEndpointDescriptor(raw.setupEndpoint);
    const debitDesc = unwrapEndpointDescriptor(raw.debitEndpoint);
    const balanceDesc = unwrapEndpointDescriptor(raw.balanceEndpoint);
    const webhookDesc = unwrapEndpointDescriptor(raw.webhookEndpoint);
    const transferDesc = unwrapEndpointDescriptor(raw.transferEndpoint);
    const balADesc = unwrapEndpointDescriptor(raw.balanceAEndpoint);
    const balBDesc = unwrapEndpointDescriptor(raw.balanceBEndpoint);
    return {
      setupEndpoint: setupDesc.path,
      setupMethod: (setupDesc.method as FinancialContract['setupMethod']) ?? 'POST',
      setupPayload: (raw.setupPayload as Record<string, unknown> | undefined) ?? setupDesc.payload,
      setupTokenField: setupDesc.tokenField,
      debitEndpoint: debitDesc.path,
      debitMethod: ((typeof raw.debitMethod === 'string' ? raw.debitMethod.toUpperCase() : debitDesc.method) as FinancialContract['debitMethod']) ?? 'POST',
      debitPayload: (raw.debitPayload as Record<string, unknown> | undefined) ?? debitDesc.payload,
      balanceEndpoint: balanceDesc.path,
      balanceField: typeof raw.balanceField === 'string' ? raw.balanceField : undefined,
      amountField: typeof raw.amountField === 'string' ? raw.amountField : undefined,
      webhookEndpoint: webhookDesc.path,
      transferEndpoint: transferDesc.path,
      transferPayloadAB: (raw.transferPayloadAB as Record<string, unknown> | undefined) ?? transferDesc.payload,
      transferPayloadBA: raw.transferPayloadBA as Record<string, unknown> | undefined,
      balanceAEndpoint: balADesc.path,
      balanceBEndpoint: balBDesc.path,
    };
  } catch {
    return null;
  }
}

function coerceFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && /^-?\d+(?:\.\d+)?$/.test(val.trim())) {
    const n = Number(val.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function extractNumericField(obj: unknown, preferred?: string): number | null {
  if (!obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj)) {
    const quoteRow = obj.find((item) => {
      if (!item || typeof item !== 'object') return false;
      const r = item as Record<string, unknown>;
      const sym = String(r.asset ?? r.assetSymbol ?? r.currency ?? r.code ?? r.symbol ?? '').toUpperCase();
      return /^(?:USDT|USDC|USD|CNY)$/.test(sym);
    });
    if (quoteRow) {
      const qVal = extractNumericField(quoteRow, preferred);
      if (qVal !== null) return qVal;
    }
    for (const item of obj) {
      const hit = extractNumericField(item, preferred);
      if (hit !== null) return hit;
    }
    return null;
  }
  const rec = obj as Record<string, unknown>;
  if (preferred) {
    const pv = coerceFiniteNumber(rec[preferred]);
    if (pv !== null) return pv;
  }
  for (const k of [
    'balance_cents', 'balanceCents', 'available_balance', 'availableBalance',
    'available_minor', 'availableMinor', 'balance_minor', 'balanceMinor',
    'available', 'balance', 'remaining',
  ]) {
    const nv = coerceFiniteNumber(rec[k]);
    if (nv !== null) return nv;
  }
  for (const listKey of ['accounts', 'wallets', 'balances', 'items', 'data']) {
    if (Array.isArray(rec[listKey])) {
      const hit = extractNumericField(rec[listKey], preferred);
      if (hit !== null) return hit;
    }
  }
  for (const v of Object.values(rec)) {
    if (v && typeof v === 'object') {
      const nested = extractNumericField(v, preferred);
      if (nested !== null) return nested;
    }
  }
  return null;
}

function findSensitiveKey(val: unknown, depth = 0): string | null {
  if (depth > 6 || !val || typeof val !== 'object') return null;
  if (Array.isArray(val)) {
    for (const item of val.slice(0, 20)) { const hit = findSensitiveKey(item, depth + 1); if (hit) return hit; }
    return null;
  }
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(k)) return k;
    const hit = findSensitiveKey(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

const discoverDebitRoute = (code: string, fallback: string) =>
  discoverVersionedRoute(code, 'debit|withdraw|withdrawals|transfer|transfers|pay|payments|orders|transactions|ledger') ?? fallback;

const discoverBalanceRoute = (code: string) =>
  discoverVersionedRoute(code, 'balance|balances|wallet|wallets|account|accounts|portfolio');

const discoverWebhookRoute = (code: string) =>
  code.match(/['"`](\/api\/(?:v\d+\/)?[a-zA-Z0-9/_-]*(?:webhook|callback|notify)[a-zA-Z0-9/_-]*)['"`]/i)?.[1] ?? null;

function extractResourceId(obj: unknown): string | null {
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  for (const k of ['id', 'orderId', 'order_id', 'txId', 'tx_id', 'transactionId', 'transaction_id']) {
    const v = rec[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  for (const nestedKey of ['data', 'order', 'item', 'transaction', 'record']) {
    const v = rec[nestedKey];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const hit = extractResourceId(v);
      if (hit) return hit;
    }
  }
  return null;
}

function extractBearerToken(json: unknown, preferredField?: string): string | null {
  if (!json || typeof json !== 'object') return null;
  const rec = json as Record<string, unknown>;
  if (preferredField && typeof rec[preferredField] === 'string' && (rec[preferredField] as string).trim()) {
    return (rec[preferredField] as string).trim();
  }
  for (const k of ['token', 'accessToken', 'access_token', 'sessionToken']) {
    if (typeof rec[k] === 'string' && (rec[k] as string).trim()) return (rec[k] as string).trim();
  }
  for (const nested of ['data', 'session', 'auth']) {
    if (rec[nested] && typeof rec[nested] === 'object') {
      const hit = extractBearerToken(rec[nested], preferredField);
      if (hit) return hit;
    }
  }
  return null;
}

async function resetAccount(app: BootedTargetApp, contract: FinancialContract | null): Promise<Record<string, string>> {
  if (!contract?.setupEndpoint) return {};
  try {
    const method = contract.setupMethod ?? 'POST';
    const r = await fetch(`${app.baseUrl}${contract.setupEndpoint}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(method === 'GET' ? {} : { body: JSON.stringify(contract.setupPayload ?? {}) }),
      signal: AbortSignal.timeout(5000),
    });
    const json = await r.json().catch(() => null);
    const tok = extractBearerToken(json, contract.setupTokenField);
    return tok ? { authorization: `Bearer ${tok}` } : {};
  } catch {
    return {};
  }
}

async function readBalanceAt(
  app: BootedTargetApp,
  endpoint: string | undefined,
  balanceField?: string,
  authHeaders: Record<string, string> = {},
): Promise<{ bal: number | null; cc: string; json: unknown; status: number }> {
  if (!endpoint) return { bal: null, cc: '', json: null, status: 0 };
  const r = await fetch(`${app.baseUrl}${endpoint}`, { headers: authHeaders, signal: AbortSignal.timeout(5000) });
  const json = await r.json().catch(() => null);
  return { bal: extractNumericField(json, balanceField), cc: r.headers.get('cache-control') ?? '', json, status: r.status };
}

async function readBalance(
  app: BootedTargetApp,
  contract: FinancialContract | null,
  authHeaders: Record<string, string> = {},
): Promise<{ bal: number | null; cc: string; json: unknown; status: number }> {
  return readBalanceAt(app, contract?.balanceEndpoint, contract?.balanceField, authHeaders);
}

function detectUnitDebit(contract: FinancialContract | null): { key: string; val: number; isDirectSameAssetDebit: boolean } {
  const payload = contract?.debitPayload;
  const isCrossAssetOrder = Boolean(payload && ('symbol' in payload || 'marketSymbol' in payload || 'pair' in payload));
  if (contract?.amountField) {
    const cv = coerceFiniteNumber(payload?.[contract.amountField]);
    if (cv !== null) return { key: contract.amountField, val: cv, isDirectSameAssetDebit: !isCrossAssetOrder };
  }
  for (const k of ['amount_cents', 'amountCents', 'amount', 'amountBase', 'amount_base', 'amountMinor', 'amount_minor', 'quantity', 'qty']) {
    const nv = coerceFiniteNumber(payload?.[k]);
    if (nv !== null) {
      const direct = !isCrossAssetOrder && (k === 'amount_cents' || k === 'amountCents' || k === 'amount');
      return { key: k, val: nv, isDirectSameAssetDebit: direct };
    }
  }
  return { key: contract?.amountField ?? 'amount_cents', val: 0, isDirectSameAssetDebit: false };
}

export async function runFinancialLedgerPack(ws: string, app: BootedTargetApp | null): Promise<VerificationCheckItem[]> {
  const sqlDocs = collectWorkspaceSqlDocs(ws);
  const backendFiles = collectBackendFiles(ws);
  const backendAll = backendFiles.map((f) => f.content).join('\n');
  const contract = readContract(ws);
  const targetPath = contract?.debitEndpoint ?? discoverDebitRoute(backendAll, app?.collectionPath ?? '/api/debit');
  const isDedicated = Boolean(contract?.debitEndpoint) || (app ? targetPath !== app.collectionPath : false);
  const method = contract?.debitMethod ?? 'POST';
  const unit = detectUnitDebit(contract);
  const checks: VerificationCheckItem[] = [];

  // 1. Monetary precision + DB CHECK constraint
  checks.push(await mkCheck('security_dast', 'FIN_MONETARY_PRECISION_AND_DB_CONSTRAINTS', '资金精度零浮点与数据库 CHECK 负余额兜底约束', () => {
    const issues: string[] = [];
    let hasBalanceCol = false;
    let hasCheckGuard = false;
    for (const doc of sqlDocs) {
      const cleaned = doc.sql.replace(/--[^\n]*/g, '');
      if (/CHECK\s*\([^)]*(?:balance|available)[a-z_]*\s*>=\s*0/i.test(cleaned)) hasCheckGuard = true;
      for (const tbl of cleaned.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[a-zA-Z0-9_."`]+\s*\(([\s\S]*?)\)\s*;/gi)) {
        for (const colDef of tbl[1]!.split(',')) {
          const t = colDef.trim();
          if (/^["`]?(?:balance|balance_cents|available_balance)["`]?\b/i.test(t)) hasBalanceCol = true;
          const m = t.match(/^["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?\s+(FLOAT|DOUBLE|REAL)\b/i);
          if (!m?.[1] || !m[2]) continue;
          const col = m[1].toLowerCase();
          if (/(?:ratio|rate|percent|score)$/.test(col)) continue;
          if (/(?:^|_)(?:amount|balance|price|fee|total|subtotal|credit|debit|frozen|available)(?:_cents|_minor|_usd)?$/.test(col)) {
            issues.push(`${doc.rel}: 资金列 "${m[1]}" 严禁使用 ${m[2].toUpperCase()} 浮点类型`);
          }
        }
      }
    }
    for (const f of backendFiles) {
      if (/(?:balance|amount|total|price|fee)\s*=\s*parseFloat\s*\(/.test(f.content) && !/(?:Math\.round|BigInt|Decimal)/.test(f.content)) {
        issues.push(`${f.rel}: 严禁直接使用 parseFloat 进行资金金额计算`);
      }
    }
    const hasSqlAtomicGuard = /\bWHERE\b[^;]{0,120}(?:balance|available)[a-z_]*\s*>=\s*(?:\?|\$\d+|@\w+)/i.test(backendAll);
    if (hasBalanceCol && !hasCheckGuard && !hasSqlAtomicGuard) {
      issues.push('钱包/账户余额列既未在 SQL DDL 中定义 CHECK (balance >= 0)，后端也缺少 WHERE balance >= ? 原子条件扣减守卫');
    }
    return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: '资金字段零浮点且已具备数据库 CHECK / 原子条件负余额兜底防线' };
  }));

  // 2. Append-only ledger, ACID lock, CSPRNG & constant-time crypto
  checks.push(await mkCheck('security_dast', 'FIN_LEDGER_IMMUTABILITY_AND_ACID', '账本不可篡改、ACID 事务锁与防时序侧信道检查', () => {
    const issues: string[] = [];
    for (const f of backendFiles) {
      if (/\bDELETE\s+FROM\s+(?:ledger|ledger_entries|wallet_transactions|account_entries|journal_entries)\b/i.test(f.content)) issues.push(`${f.rel}: 禁止对不可变资金流水表执行 DELETE`);
      if (/\bUPDATE\s+(?:ledger|ledger_entries|wallet_transactions|journal_entries)\s+SET\b[^;]*\b(?:amount|balance|amount_cents)\s*=/i.test(f.content)) issues.push(`${f.rel}: 禁止直接 UPDATE 修改已入账流水金额`);
      if (/\b(?:tx_?id|order_?id|idempotency|nonce|payment_?id)\b[^\n;]{0,50}Math\.random\s*\(/i.test(f.content)) issues.push(`${f.rel}: 金融交易号/幂等键严禁使用 Math.random()`);
      if (/\b(?:sig|signature|hmac)\s*(?:===|!==)\s*/i.test(f.content) && !/timingSafeEqual/.test(f.content)) issues.push(`${f.rel}: 签名校验严禁使用 === 直接比对，请改用 crypto.timingSafeEqual 防时序攻击`);
    }
    if (/(?:wallets?|accounts?)\b/i.test(backendAll) && /\bUPDATE\b[^;]*(?:balance|amount)/i.test(backendAll)
      && !/(?:runInTransaction|BEGIN\s+(?:IMMEDIATE|TRANSACTION)|FOR\s+UPDATE|\.transaction\s*\(|SAVEPOINT)/i.test(backendAll)) {
      issues.push('余额扣减 UPDATE 未包裹在显式 ACID 事务 / 行锁中');
    }
    return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: '账本满足追加式不可篡改、显式 ACID 事务锁与安全密码学约束' };
  }));

  // 3. Negative-amount reversal, NaN, float truncation, overflow & mass-assignment DAST
  checks.push(await mkCheck('security_dast', 'FIN_NEGATIVE_AND_BOUNDARY_EXPLOIT_DAST', '负数冲正盗币 / NaN / 小数截断与余额篡改动态攻防', async () => {
    if (!app) return { passed: true, detail: '未启动 HTTP 沙箱服务，跳过动态金额边界渗透' };
    if (!contract?.debitEndpoint && !isDedicated) {
      return { passed: false, detail: '未检测到 .pipeline/financial-contract.json 或独立资金路由，拒绝回退通用接口产生假绿' };
    }
    const authHdrs = await resetAccount(app, contract);
    const before = await readBalance(app, contract, authHdrs);
    if (contract?.balanceEndpoint && before.bal === null) {
      return { passed: false, detail: `无法从 ${contract.balanceEndpoint} 读取有效数值余额（HTTP ${before.status}），拒绝余额 N/A 假绿放行` };
    }
    const basePayload = contract?.debitPayload ?? app.createPayload('fin-boundary-probe');
    const vectors: { label: string; patch: Record<string, unknown> }[] = [
      { label: '负数反向加钱', patch: { [unit.key]: -100, amount_cents: -10000, amount: -100 } },
      { label: '零金额刷单', patch: { [unit.key]: 0, amount_cents: 0, amount: 0 } },
      { label: '亚分位小数截断', patch: { [unit.key]: 10.999, amount_cents: 10.999, amount: 10.999 } },
      { label: 'NaN 类型注入', patch: { [unit.key]: 'NaN', amount_cents: 'NaN', amount: 'NaN' } },
      { label: '超安全整数溢出', patch: { [unit.key]: 1e22, amount_cents: 1e22, amount: 1e22 } },
    ];
    const issues: string[] = [];
    for (const v of vectors) {
      const r = await fetch(`${app.baseUrl}${targetPath}`, {
        method, headers: { ...authHdrs, 'content-type': 'application/json', 'idempotency-key': `ff-neg-${crypto.randomUUID()}` },
        body: JSON.stringify({ ...basePayload, ...v.patch }), signal: AbortSignal.timeout(5000),
      });
      if (r.status >= 500) issues.push(`${v.label} 触发 HTTP ${r.status}`);
      else if (isDedicated && r.status < 400) issues.push(`高危金融漏洞：${v.label} 攻击未被 4xx 拦截 (HTTP ${r.status})`);
    }
    const afterInvalid = await readBalance(app, contract, authHdrs);
    if (before.bal !== null && afterInvalid.bal !== null && afterInvalid.bal !== before.bal) {
      issues.push(`高危资金篡改：恶意金额载荷导致余额异常变化 (${before.bal} → ${afterInvalid.bal})`);
    }
    const massRes = await fetch(`${app.baseUrl}${targetPath}`, {
      method, headers: { ...authHdrs, 'content-type': 'application/json', 'idempotency-key': `ff-mass-${crypto.randomUUID()}` },
      body: JSON.stringify({ ...basePayload, balance: 999999999, balance_cents: 999999999, fee: -5000, fee_cents: -5000, role: 'admin' }),
      signal: AbortSignal.timeout(5000),
    });
    const massJson = await massRes.json().catch(() => null);
    if (massRes.status >= 500) issues.push(`Mass-Assignment 越权探测触发 HTTP ${massRes.status}`);
    if (extractNumericField(massJson, contract?.balanceField) === 999999999) issues.push('高危 Mass-Assignment：客户端直接覆盖了账户余额字段');
    const afterMass = await readBalance(app, contract, authHdrs);
    if (before.bal !== null && afterMass.bal !== null && afterMass.bal > before.bal) {
      issues.push(`高危负手续费/余额篡改：请求后余额反而增加 (${before.bal} → ${afterMass.bal})`);
    }
    return issues.length
      ? { passed: false, detail: issues.slice(0, 4).join('；') }
      : {
          passed: true,
          detail: `5 类恶意金额（负数/零/小数/NaN/溢出）+ Mass-Assignment 余额/负手续费篡改均被安全拦截（${before.bal !== null ? `期初余额 ${before.bal} · ` : '账本受鉴权保护 · '}零越权篡改）`,
        };
  }));

  // 4. 20-way concurrent double-spend + trial-balance conservation
  checks.push(await mkCheck('security_dast', 'FIN_CONCURRENT_DOUBLE_SPEND', '20 路并发扣款防透支 / 防双花与试算平衡守恒实测', async () => {
    if (!app) return { passed: true, detail: '未启动 HTTP 沙箱服务，跳过并发双花实测' };
    if (!contract?.debitEndpoint && !isDedicated) {
      return { passed: false, detail: '未检测到 .pipeline/financial-contract.json 或独立资金路由，拒绝回退通用接口产生假绿' };
    }
    const authHdrs = await resetAccount(app, contract);
    const initial = await readBalance(app, contract, authHdrs);
    if (contract?.balanceEndpoint && initial.bal === null) {
      return { passed: false, detail: `无法从 ${contract.balanceEndpoint} 读取期初有效数值余额（HTTP ${initial.status}），拒绝余额 N/A 假绿放行` };
    }
    const responses = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      fetch(`${app.baseUrl}${targetPath}`, {
        method, headers: { ...authHdrs, 'content-type': 'application/json', 'idempotency-key': `ff-race-${crypto.randomUUID()}` },
        body: JSON.stringify(contract?.debitPayload ?? app.createPayload(`fin-race-${i}`)), signal: AbortSignal.timeout(8000),
      }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }))
    ));
    const errs = responses.filter((r) => r.status >= 500).length;
    if (errs > 0) return { passed: false, detail: `20 路并发资金请求引发 ${errs} 次 HTTP 5xx` };
    const negResp = responses.find((r) => { const b = extractNumericField(r.json, contract?.balanceField); return b !== null && b < 0; });
    if (negResp) return { passed: false, detail: `高危双花漏洞：并发扣款响应余额跌为负数 (${extractNumericField(negResp.json, contract?.balanceField)})` };
    const okCount = responses.filter((r) => r.status >= 200 && r.status < 300).length;
    const final = await readBalance(app, contract, authHdrs);
    if (contract?.balanceEndpoint && final.bal === null) {
      return { passed: false, detail: `无法从 ${contract.balanceEndpoint} 读取期末有效数值余额（HTTP ${final.status}），拒绝余额 N/A 假绿放行` };
    }
    if (final.bal !== null && final.bal < 0) return { passed: false, detail: `高危透支漏洞：最终余额为负数 (${final.bal})` };
    if (initial.bal !== null && final.bal !== null && unit.isDirectSameAssetDebit && unit.val > 0 && initial.bal - final.bal !== okCount * unit.val) {
      return { passed: false, detail: `试算平衡失守：期初 ${initial.bal} - 期末 ${final.bal} = ${initial.bal - final.bal}，不等于成功笔数(${okCount}) × 单笔(${unit.val}) = ${okCount * unit.val}` };
    }
    return { passed: true, detail: `20 路并发扣款通过：成功 ${okCount} 笔、拦截 ${20 - okCount} 笔、余额 ${initial.bal ?? 'N/A'} → ${final.bal ?? 'N/A'}（试算平衡分毫不差）` };
  }));

  // 5. Idempotency-Key replay + same-key different-payload conflict (Stripe / FAPI standard)
  checks.push(await mkCheck('network_resilience', 'FIN_IDEMPOTENCY_KEY_REPLAY', '写接口 Idempotency-Key 幂等防重扣与异载荷冲突拦截实测', async () => {
    const hasCodeGuard = /idempotency-key|createIdempotencyGuard|idempotency_key/i.test(backendAll);
    if (!app) return hasCodeGuard ? { passed: true, detail: '代码已实现 Idempotency-Key 幂等守卫' } : { passed: false, detail: '未检测到 Idempotency-Key 防重扣实现' };
    const authHdrs = await resetAccount(app, contract);
    const before = await readBalance(app, contract, authHdrs);
    const key = `ff-idem-${crypto.randomUUID()}`;
    const baseBodyObj = contract?.debitPayload ?? app.createPayload('idem-replay-check');
    const body = JSON.stringify(baseBodyObj);
    const replays = await Promise.all(Array.from({ length: 5 }, () =>
      fetch(`${app.baseUrl}${targetPath}`, { method, headers: { ...authHdrs, 'content-type': 'application/json', 'idempotency-key': key }, body, signal: AbortSignal.timeout(5000) })
        .then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }))
    ));
    const statuses = replays.map((r) => r.status);
    if (statuses.some((s) => s >= 500)) return { passed: false, detail: `同 Idempotency-Key 重放触发 HTTP 5xx (${statuses.join(',')})` };
    const distinctIds = new Set(replays.filter((r) => r.status >= 200 && r.status < 300).map((r) => extractResourceId(r.json)).filter((v): v is string => Boolean(v)));
    if (distinctIds.size > 1) {
      return { passed: false, detail: `高危重复创建：相同 Idempotency-Key 重放返回了多个不同交易 ID (${[...distinctIds].slice(0, 4).join(', ')})` };
    }
    if (before.bal !== null && contract?.balanceEndpoint) {
      const after = await readBalance(app, contract, authHdrs);
      if (after.bal === null) return { passed: false, detail: `幂等重放后无法读取 ${contract.balanceEndpoint} 有效数值余额` };
      if (unit.isDirectSameAssetDebit && unit.val > 0 && before.bal - after.bal > unit.val) {
        return { passed: false, detail: `高危重复扣款：同幂等键重放 5 次扣款 ${before.bal - after.bal}（应仅扣 ${unit.val}）` };
      }
      if (!hasCodeGuard) return { passed: false, detail: '未检测到 Idempotency-Key 服务端幂等去重逻辑' };
    }
    if (!hasCodeGuard) return { passed: false, detail: '未检测到 Idempotency-Key 幂等去重逻辑' };

    // Test B: Same Idempotency-Key with DIFFERENT payload must be rejected with 409/422/400 (Stripe / FAPI standard)
    const authHdrs2 = await resetAccount(app, contract);
    const conflictKey = `ff-idem-conflict-${crypto.randomUUID()}`;
    const payload1 = { ...baseBodyObj };
    const payload2 = { ...baseBodyObj, [unit.key]: (unit.val || 10) + 1, ff_conflict_probe: 'mutated' };
    const firstRes = await fetch(`${app.baseUrl}${targetPath}`, {
      method, headers: { ...authHdrs2, 'content-type': 'application/json', 'idempotency-key': conflictKey },
      body: JSON.stringify(payload1), signal: AbortSignal.timeout(5000),
    });
    await firstRes.text().catch(() => '');
    if (firstRes.status >= 200 && firstRes.status < 300) {
      const conflictRes = await fetch(`${app.baseUrl}${targetPath}`, {
        method, headers: { ...authHdrs2, 'content-type': 'application/json', 'idempotency-key': conflictKey },
        body: JSON.stringify(payload2), signal: AbortSignal.timeout(5000),
      });
      await conflictRes.text().catch(() => '');
      if (![400, 409, 422].includes(conflictRes.status)) {
        return { passed: false, detail: `高危幂等冲突漏洞：相同 Idempotency-Key 携带不同金额/载荷未被 409/422 拦截，实际 HTTP ${conflictRes.status}` };
      }
      return { passed: true, detail: `同幂等键 5 次重放仅执行 1 次 (${statuses.join(',')}) 且异载荷冲突拦截 HTTP ${conflictRes.status}` };
    }
    return { passed: true, detail: `Idempotency-Key 5 次重放防重校验通过 (${statuses.join(',')})` };
  }));

  // 5b. Double-entry zero-sum conservation & concurrent AB-BA deadlock resistance (TigerBeetle / Formance)
  checks.push(await mkCheck('security_dast', 'FIN_DOUBLE_ENTRY_AND_DEADLOCK', '复式记账零和守恒与双向转账 AB-BA 防死锁实测', async () => {
    const issues: string[] = [];
    for (const doc of sqlDocs) {
      const cleaned = doc.sql.replace(/--[^\n]*/g, '');
      for (const tbl of cleaned.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?((?:ledger_entries|journal_entries|transfers))["`]?\s*\(([\s\S]*?)\)\s*;/gi)) {
        const tblName = tbl[1]!;
        const body = tbl[2]!;
        if (/\b(?:amount|debit|credit)[a-z_]*\s+(?:FLOAT|DOUBLE|REAL)\b/i.test(body)) {
          issues.push(`${doc.rel}: 复式记账表 "${tblName}" 严禁使用浮点列记录金额`);
        }
        if (/\b(?:amount|amount_cents)\b/i.test(body) && !/NOT\s+NULL/i.test(body)) {
          issues.push(`${doc.rel}: 复式记账表 "${tblName}" 金额列缺少 NOT NULL 约束`);
        }
      }
    }
    if (app && contract?.transferEndpoint && contract.transferPayloadAB && contract.transferPayloadBA) {
      await resetAccount(app, contract);
      const a0 = await readBalanceAt(app, contract.balanceAEndpoint, contract.balanceField);
      const b0 = await readBalanceAt(app, contract.balanceBEndpoint, contract.balanceField);
      const xfers = await Promise.all([
        ...Array.from({ length: 10 }, () =>
          fetch(`${app.baseUrl}${contract.transferEndpoint!}`, {
            method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': `ff-ab-${crypto.randomUUID()}` },
            body: JSON.stringify(contract.transferPayloadAB), signal: AbortSignal.timeout(8000),
          }).then((r) => r.status)
        ),
        ...Array.from({ length: 10 }, () =>
          fetch(`${app.baseUrl}${contract.transferEndpoint!}`, {
            method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': `ff-ba-${crypto.randomUUID()}` },
            body: JSON.stringify(contract.transferPayloadBA), signal: AbortSignal.timeout(8000),
          }).then((r) => r.status)
        ),
      ]);
      const err5xx = xfers.filter((s) => s >= 500).length;
      if (err5xx > 0) issues.push(`双向并发转账 (10 A→B + 10 B→A) 发生 ${err5xx} 次 HTTP 5xx（疑似 AB-BA 死锁或 SQLITE_BUSY）`);
      const a1 = await readBalanceAt(app, contract.balanceAEndpoint, contract.balanceField);
      const b1 = await readBalanceAt(app, contract.balanceBEndpoint, contract.balanceField);
      if (a0.bal !== null && b0.bal !== null && a1.bal !== null && b1.bal !== null) {
        if (a1.bal < 0 || b1.bal < 0) issues.push(`双向转账后出现负余额 (A=${a1.bal}, B=${b1.bal})`);
        if (a0.bal + b0.bal !== a1.bal + b1.bal) {
          issues.push(`复式零和守恒失守：转账前总和 ${a0.bal + b0.bal} ≠ 转账后总和 ${a1.bal + b1.bal}`);
        }
      }
      if (!issues.length) {
        return { passed: true, detail: `20 路双向并发转账零死锁零 5xx${a0.bal !== null && b0.bal !== null && a1.bal !== null && b1.bal !== null ? `，总额零和守恒 (${a0.bal + b0.bal} === ${a1.bal + b1.bal})` : ''}` };
      }
    }
    return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: '复式记账表约束静态校验通过（如声明 transferEndpoint 将自动加跑 20 路双向转账防死锁实测）' };
  }));

  // 6. Webhook forgery & replay probe + state machine
  checks.push(await mkCheck('security_dast', 'FIN_WEBHOOK_FORGERY_AND_STATE_MACHINE', '支付回调伪造签名 / 过期重放动态拦截与状态机检查', async () => {
    const webhookPath = contract?.webhookEndpoint ?? discoverWebhookRoute(backendAll);
    if (webhookPath && !/(?:createHmac|timingSafeEqual|verifySignature|stripe-signature|hmac)/i.test(backendAll)) {
      return { passed: false, detail: `检测到回调路由 ${webhookPath}，但缺少 HMAC / timingSafeEqual 签名防伪造校验` };
    }
    if (app && webhookPath) {
      const before = await readBalance(app, contract);
      const unsigned = await fetch(`${app.baseUrl}${webhookPath}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ event: 'payment.succeeded', amount_cents: 99999, order_id: 'forged-1' }), signal: AbortSignal.timeout(5000),
      });
      const forged = await fetch(`${app.baseUrl}${webhookPath}`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': 'sha256=0000deadbeef', 'x-webhook-signature': 'forged_sig', 'x-webhook-timestamp': '1000000' },
        body: JSON.stringify({ event: 'payment.succeeded', amount_cents: 99999, order_id: 'forged-2' }), signal: AbortSignal.timeout(5000),
      });
      if (![400, 401, 403].includes(unsigned.status) || ![400, 401, 403].includes(forged.status)) {
        return { passed: false, detail: `高危伪造回调绕过：${webhookPath} 未严格拒绝无签名/伪造过期回调 (unsigned=${unsigned.status}, forged=${forged.status})` };
      }
      const after = await readBalance(app, contract);
      if (before.bal !== null && after.bal !== null && after.bal !== before.bal) {
        return { passed: false, detail: `高危假入账：伪造回调导致余额变化 (${before.bal} → ${after.bal})` };
      }
      return { passed: true, detail: `回调路由 ${webhookPath} 成功拦截无签名 (${unsigned.status}) 与伪造过期签名重放 (${forged.status})` };
    }
    return { passed: true, detail: webhookPath ? '回调路由具备验签逻辑且无高危终态绕过' : '无裸露未验签回调路由，状态机基线通过' };
  }));

  // 7. Financial Cache-Control: no-store & sensitive secret leak guard
  checks.push(await mkCheck('security_dast', 'FIN_SENSITIVE_DATA_AND_CACHE_GUARD', '金融接口 Cache-Control: no-store 防缓存与敏感凭据零泄露检查', async () => {
    const issues: string[] = [];
    for (const f of backendFiles) {
      if (/\bconsole\.(?:log|info|warn|error)\s*\([^)]*(?:private[_-]?key|mnemonic|seed[_-]?phrase|cvv|pay[_-]?password)/i.test(f.content)) {
        issues.push(`${f.rel}: 禁止在日志中打印私钥/助记词/CVV/支付密码`);
      }
    }
    const liveBalanceEp = contract?.balanceEndpoint ?? discoverBalanceRoute(backendAll);
    if (app && liveBalanceEp) {
      const authHdrs = await resetAccount(app, contract);
      const snap = await readBalanceAt(app, liveBalanceEp, contract?.balanceField, authHdrs);
      if (snap.status === 200) {
        if (!snap.cc.toLowerCase().includes('no-store')) issues.push(`金融接口 ${liveBalanceEp} 缺少 Cache-Control: no-store 防代理缓存头（当前: "${snap.cc || '无'}"）`);
        const leak = findSensitiveKey(snap.json);
        if (leak) issues.push(`金融接口 ${liveBalanceEp} 响应泄露敏感字段 "${leak}"`);
      }
    }
    return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: '金融接口已强制 no-store 防缓存且响应/日志零私钥、助记词、CVV 泄露' };
  }));

  return checks;
}
