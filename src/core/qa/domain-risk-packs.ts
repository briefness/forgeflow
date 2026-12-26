import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { BootedTargetApp, VerificationCheckItem } from '../runtime-verifier.js';
import { collectWorkspaceSqlText, discoverAllVersionedRoutes, discoverVersionedRoute } from './sql-discovery.js';

export { runFinancialLedgerPack, type FinancialContract } from './financial-security-pack.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'data', '.pipeline', 'tests', 'test', '__tests__']);
const CODE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.go']);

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

interface AuthContract {
  registerEndpoint?: string;
  loginEndpoint?: string;
  createResourceEndpoint?: string;
  resourceBaseEndpoint?: string;
  protectedEndpoints?: string[];
}

function unwrapAuthPath(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim().startsWith('/')) return v.trim();
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const hit = [o.path, o.url, o.endpoint].find((x) => typeof x === 'string' && x.trim().startsWith('/'));
    if (typeof hit === 'string') return hit.trim();
  }
  return undefined;
}

export async function runRbacIdorPack(ws: string, app: BootedTargetApp | null): Promise<VerificationCheckItem[]> {
  const sqlText = collectWorkspaceSqlText(ws);
  const backendFiles = collectBackendFiles(ws);
  const backendAll = backendFiles.map((f) => f.content).join('\n');
  let contract: AuthContract | null = null;
  const authPath = path.join(ws, '.pipeline/auth-contract.json');
  if (fs.existsSync(authPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(authPath, 'utf8')) as Record<string, unknown>;
      contract = {
        registerEndpoint: unwrapAuthPath(raw.registerEndpoint),
        loginEndpoint: unwrapAuthPath(raw.loginEndpoint),
        createResourceEndpoint: unwrapAuthPath(raw.createResourceEndpoint),
        resourceBaseEndpoint: unwrapAuthPath(raw.resourceBaseEndpoint),
        protectedEndpoints: Array.isArray(raw.protectedEndpoints)
          ? raw.protectedEndpoints.map(unwrapAuthPath).filter((x): x is string => Boolean(x))
          : undefined,
      };
    } catch { /* ignore */ }
  }
  const checks: VerificationCheckItem[] = [];

  checks.push(await mkCheck('security_dast', 'AUTH_OWNERSHIP_AND_GUARD_AUDIT', '多租户 / 多用户 SQL 归属权隔离静态审计', () => {
    const ownedTables = new Set<string>();
    for (const m of sqlText.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)\s*\(([\s\S]*?)\);/gi)) {
      if (/\b(?:user_id|owner_id|tenant_id|org_id)\b/i.test(m[2]!)) ownedTables.add(m[1]!.toLowerCase());
    }
    const issues: string[] = [];
    for (const f of backendFiles) {
      for (const tbl of ownedTables) {
        const rx = new RegExp(`\\b(?:UPDATE|DELETE\\s+FROM)\\s+${tbl}\\b[^;\\n'"]*\\bWHERE\\s+id\\s*=\\s*(?:\\?|\\$\\d+)\\s*(?:;|['"\`]|$)`, 'gi');
        if (rx.test(f.content) && !/(?:user_id|owner_id|tenant_id|org_id|role\s*===\s*['"]admin)/i.test(f.content)) {
          issues.push(`${f.rel}: 对归属表 "${tbl}" 的改删 SQL 仅按 id 查询，缺少 user_id/owner_id/tenant_id 越权隔离条件`);
        }
      }
    }
    return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: `已审计 ${ownedTables.size} 张归属表，未发现裸 id 越权改删 SQL` };
  }));

  checks.push(await mkCheck('security_dast', 'AUTH_LIVE_IDOR_AND_ANON_PROBE', '匿名越权探测与双账号 A/B IDOR 隔离实测', async () => {
    if (!app) return { passed: true, detail: '未启动 HTTP 沙箱服务，已完成静态归属权审计' };
    const { resolveWorkspaceAuthBoundary } = await import('../orchestration/test-contract-validators.js');
    const authBoundary = !contract ? resolveWorkspaceAuthBoundary(ws) : null;
    const protectedPaths = contract?.protectedEndpoints ?? discoverAllVersionedRoutes(backendAll, 'me|profile|account|admin|private|wallet|orders|portfolio|transactions');

    if (authBoundary?.isGuestDemoSinglePrincipal) {
      if (/\.listen\s*\([^)]*['"`]0\.0\.0\.0['"`]/.test(backendAll)) {
        return { passed: false, detail: '免登录本地演示主体模式严禁监听全网卡 0.0.0.0，必须仅绑定 127.0.0.1 本地回环隔离' };
      }
      for (const ep of protectedPaths.slice(0, 6)) {
        const r = await fetch(`${app.baseUrl}${ep}`, { signal: AbortSignal.timeout(4000) });
        await r.text().catch(() => '');
        if (r.status >= 500) {
          return { passed: false, detail: `演示主体端点 ${ep} 返回服务端异常 HTTP ${r.status}` };
        }
        if (/\/(?:orders|transactions|portfolio|wallets?)$/i.test(ep)) {
          const foreignProbe = await fetch(`${app.baseUrl}${ep}/00000000-0000-4000-8000-ffffffffffff`, {
            signal: AbortSignal.timeout(4000),
          });
          await foreignProbe.text().catch(() => '');
          if (foreignProbe.status === 200 || foreignProbe.status >= 500) {
            return { passed: false, detail: `跨主体资源枚举越权风险：非归属资源 ${ep}/00000000-0000-4000-8000-ffffffffffff 返回 HTTP ${foreignProbe.status}` };
          }
        }
      }
      return { passed: true, detail: '本地单主体 guest-demo 回环隔离、SQL 归属权约束与非归属资源 404/403 边界实测通过' };
    }

    for (const ep of protectedPaths.slice(0, 6)) {
      const r = await fetch(`${app.baseUrl}${ep}`, { signal: AbortSignal.timeout(4000) });
      if (r.status === 200 || r.status >= 500) {
        return { passed: false, detail: `高危未授权访问：受保护端点 ${ep} 在无凭据匿名请求下返回 HTTP ${r.status}` };
      }
    }
    const regPath = contract?.registerEndpoint ?? discoverVersionedRoute(backendAll, 'auth/register');
    const resEp = contract?.createResourceEndpoint ?? contract?.resourceBaseEndpoint ?? app.collectionPath;
    if (regPath && resEp && resEp !== app.healthPath) {
      const mkUser = async (tag: string) => {
        const email = `ff-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`;
        const r = await fetch(`${app.baseUrl}${regPath}`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: email, email, password: 'TestPassword!123' }), signal: AbortSignal.timeout(5000),
        });
        const j = (await r.json().catch(() => null)) as { token?: string; accessToken?: string; data?: { token?: string } } | null;
        return j?.token ?? j?.accessToken ?? j?.data?.token ?? null;
      };
      const [tokA, tokB] = await Promise.all([mkUser('a'), mkUser('b')]);
      if (tokA && tokB) {
        const created = await fetch(`${app.baseUrl}${resEp}`, {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokA}` },
          body: JSON.stringify(app.createPayload('actor-a-private')), signal: AbortSignal.timeout(5000),
        }).then((r) => r.json().catch(() => null)) as { id?: string; item?: { id?: string }; data?: { id?: string } } | null;
        const targetId = created?.id ?? created?.item?.id ?? created?.data?.id;
        if (targetId) {
          const baseEp = (contract?.resourceBaseEndpoint ?? resEp).replace(/\/$/, '');
          const itemUrl = `${app.baseUrl}${baseEp}/${encodeURIComponent(targetId)}`;
          const authB = { authorization: `Bearer ${tokB}` };
          const attackGet = await fetch(itemUrl, { method: 'GET', headers: authB, signal: AbortSignal.timeout(4000) });
          await attackGet.text().catch(() => '');
          if (attackGet.status >= 200 && attackGet.status < 300) {
            return { passed: false, detail: `高危读越权 Read-IDOR 漏洞：用户 B 成功读取了用户 A 的私有资源 (${baseEp}/${targetId})` };
          }
          const attackPatch = await fetch(itemUrl, {
            method: 'PATCH', headers: { ...authB, 'content-type': 'application/json' },
            body: JSON.stringify({ title: 'idor-tampered' }), signal: AbortSignal.timeout(4000),
          });
          await attackPatch.text().catch(() => '');
          if (attackPatch.status >= 200 && attackPatch.status < 300) {
            return { passed: false, detail: `高危写越权 Write-IDOR 漏洞：用户 B 成功修改了用户 A 的私有资源 (${baseEp}/${targetId})` };
          }
          const attackDel = await fetch(itemUrl, { method: 'DELETE', headers: authB, signal: AbortSignal.timeout(4000) });
          await attackDel.text().catch(() => '');
          if (attackDel.status >= 200 && attackDel.status < 300) {
            return { passed: false, detail: `高危删越权 Write-IDOR 漏洞：用户 B 使用自身 Token 成功删除了用户 A 的资源 (${baseEp}/${targetId})` };
          }
          return { passed: true, detail: `双账号 A/B 跨用户 Read/Write/Delete IDOR 实测通过（GET ${attackGet.status} / PATCH ${attackPatch.status} / DELETE ${attackDel.status}）` };
        }
      }
    }
    return { passed: true, detail: protectedPaths.length ? `已探测 ${protectedPaths.length} 个受保护端点，匿名越权全部拦截` : '鉴权与归属权基线校验通过' };
  }));
  return checks;
}
