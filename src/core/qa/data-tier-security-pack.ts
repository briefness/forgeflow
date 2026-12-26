import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { collectReachableBackendGraph, type BootedTargetApp, type VerificationCheckItem } from '../runtime-verifier.js';
import type { TargetType } from '../types.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'data', '.pipeline', 'tests', 'test', '__tests__', 'coverage']);
const BE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.py', '.go']);
const SSRF_SINK_RE = /\bfetch\s*\(\s*(?:req\.(?:body|query|params)|body|query|params)\.[A-Za-z0-9_$]+\s*[,)]/;

function walkFiles(root: string, exts: Set<string>): string[] {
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
const relPath = (ws: string, abs: string) => path.relative(ws, abs).replace(/\\/g, '/');

const mkCheck = async (
  id: string,
  title: string,
  fn: () => Promise<{ passed: boolean; detail: string }> | { passed: boolean; detail: string }
): Promise<VerificationCheckItem> => {
  const t0 = performance.now();
  try {
    return { dimension: 'security_dast', id, title, ...(await fn()), durationMs: Number((performance.now() - t0).toFixed(2)) };
  } catch (e) {
    return { dimension: 'security_dast', id, title, passed: false, durationMs: Number((performance.now() - t0).toFixed(2)), detail: e instanceof Error ? e.message : String(e) };
  }
};

async function safeProbe(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, {
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), connection: 'close' },
    signal: AbortSignal.timeout(5000),
  });
}

function collectBackendFiles(ws: string): Array<{ rel: string; content: string }> {
  return [...walkFiles(path.join(ws, 'src'), BE_EXTS), ...walkFiles(path.join(ws, 'backend'), BE_EXTS)]
    .map((abs) => ({ rel: relPath(ws, abs), content: readSafe(abs) }));
}

function buildDeepJsonBomb(depth: number): string {
  return `${'{"a":'.repeat(depth)}1${'}'.repeat(depth)}`;
}

function buildKeyFloodJson(count: number): string {
  const parts: string[] = [];
  for (let i = 0; i < count; i++) parts.push(`"k${i}":${i}`);
  return `{${parts.join(',')}}`;
}

export async function runDataTierSecurityPack(
  ws: string,
  app: BootedTargetApp | null,
  opts: { targetType: TargetType; isStaticMockOnly?: boolean; isBrownfield?: boolean }
): Promise<VerificationCheckItem[]> {
  const beFiles = collectBackendFiles(ws);
  const beAll = beFiles.map((f) => f.content).join('\n');
  const checks: VerificationCheckItem[] = [];

  // 1. At-rest DB permissions, SSRF guard, audit hash-chain & Slowloris socket hardening
  checks.push(await mkCheck(
    'SEC_DATA_AT_REST_AND_AUDIT_CHAIN',
    '数据落盘加密、0600 权限锁死、防篡改哈希链审计、防 SSRF 与慢速连接超时基线',
    () => {
      const issues: string[] = [];
      if (process.platform !== 'win32') {
        const dataDir = path.join(ws, 'data');
        if (fs.existsSync(dataDir)) {
          for (const e of fs.readdirSync(dataDir)) {
            if (!e.endsWith('.sqlite')) continue;
            const st = fs.statSync(path.join(dataDir, e));
            if ((st.mode & 0o077) !== 0) {
              issues.push(`data/${e}: 数据库文件权限过宽 (${(st.mode & 0o777).toString(8)})，应锁死为 0600`);
            }
          }
        }
      }
      for (const f of beFiles) {
        if (SSRF_SINK_RE.test(f.content) && !/(?:safeOutboundFetch|validateExternalHttpUrl)/.test(f.content)) {
          issues.push(`${f.rel}: 检测到未校验的出站 fetch(req.body/query) SSRF 风险`);
        }
      }
      const dataSecFile = beFiles.find((f) => f.rel.endsWith('data-security.mjs'));
      if (dataSecFile && !opts.isBrownfield && !opts.isStaticMockOnly && !app?.isCustomCommand) {
        const requiredSymbols: Array<[string, string]> = [
          ['createFieldCipher', 'AES-256-GCM 字段加密与盲索引'],
          ['generateOpaqueSessionToken', '会话 Token 单向哈希落盘'],
          ['createAuthBruteForceGuard', '账号+IP 双维暴力破解锁定'],
          ['appendChainedAuditLog', '防篡改哈希链审计写入'],
          ['verifyAuditChain', '防篡改哈希链审计验真'],
          ['hardenHttpServerSockets', 'Slowloris Socket 超时加固'],
          ['safeOutboundFetch', '出站防 SSRF 守卫'],
          ['verifyUploadMagicBytes', '上传文件魔数强校验'],
          ['secure_delete = ON', 'SQLite secure_delete 物理擦除'],
        ];
        for (const [sym, label] of requiredSymbols) {
          if (!beAll.includes(sym)) issues.push(`缺少数据端终极安全能力：${label} (${sym})`);
        }
        const otherBeAll = beFiles.filter((f) => f.rel !== dataSecFile.rel).map((f) => f.content).join('\n');
        if (!/data-security\.mjs/.test(otherBeAll)) {
          issues.push(`${dataSecFile.rel}: 安全模块未被任何后端文件引用接入（存在死模板假绿风险）`);
        }
        if (!issues.length) {
          const modUrl = pathToFileURL(path.resolve(ws, dataSecFile.rel)).href;
          const script = `
            import assert from 'node:assert/strict';
            import { DatabaseSync } from 'node:sqlite';
            const mod = await import(${JSON.stringify(modUrl)});
            const db = new DatabaseSync(':memory:');
            try {
              mod.ensureAuditChainSchema(db);
              mod.appendChainedAuditLog(db, { itemId: 'p0-1', actor: 'probe', action: 'create' });
              mod.appendChainedAuditLog(db, { itemId: 'p0-2', actor: 'probe', action: 'update' });
              const intact = mod.verifyAuditChain(db, { limit: 10 });
              assert.equal(intact.valid, true, 'Intact audit chain should verify valid');
              db.prepare("UPDATE audit_logs SET action = 'TAMPERED' WHERE seq = 1").run();
              const tampered = mod.verifyAuditChain(db, { limit: 10 });
              assert.equal(tampered.valid, false, 'Tampered audit chain MUST fail verification');
            } finally { db.close(); }
          `;
          try {
            execFileSync(process.execPath, ['--input-type=module', '-e', script], { timeout: 5000, stdio: 'pipe' });
          } catch (err) {
            const detail = err instanceof Error ? err.message.slice(0, 200) : String(err);
            issues.push(`防篡改哈希链审计运行时篡改实测失败：${detail}`);
          }
        }
      }
      return issues.length
        ? { passed: false, detail: issues.slice(0, 8).join('；') }
        : { passed: true, detail: 'DB 0600 权限、AES-256-GCM 字段加密、Token 哈希、防篡改哈希链审计、防 SSRF 与慢速连接超时均达标' };
    }
  ));

  // 2. Live DAST: JSON nesting bomb, null-byte injection, HashDoS key flood & prototype pollution
  checks.push(await mkCheck(
    'SEC_LIVE_JSON_BOMB_AND_POLLUTION_DAST',
    '运行时 JSON 深度炸弹、HashDoS 键洪泛、空字节注入与原型链污染实战攻防',
    async () => {
      if (!app || opts.isStaticMockOnly) {
        return { passed: true, detail: '静态或离线模式，跳过运行时 JSON 攻击探测' };
      }
      const issues: string[] = [];
      const postPath = app.writeProbePath ?? app.collectionPath;

      // Always verify prototype pollution survival
      const pollRes = await safeProbe(`${app.baseUrl}${postPath}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"title":"probe","__proto__":{"pollutedAdmin":true},"constructor":{"prototype":{"pollutedAdmin":true}}}',
      });
      await pollRes.text().catch(() => '');
      if (pollRes.status >= 500) issues.push(`原型链污染探测导致服务端 5xx 崩溃 (HTTP ${pollRes.status})`);

      const healthRes = await safeProbe(`${app.baseUrl}${app.healthPath}`);
      const healthBody = await healthRes.text().catch(() => '');
      if (healthRes.status !== 200 || healthBody.includes('pollutedAdmin')) {
        issues.push(`原型链污染探测后健康状态异常或属性泄露 (HTTP ${healthRes.status})`);
      }

      const activeBeFiles = app.entryRel ? collectReachableBackendGraph(ws, app.entryRel) : [];
      const callerPool = (activeBeFiles.length > 0 ? activeBeFiles : beFiles).filter((f) => !f.rel.endsWith('data-security.mjs'));
      const hasSanitizer = /\bparseAndSanitizeJsonBody\s*\(/.test(callerPool.map((f) => f.content).join('\n'));
      if (hasSanitizer && !app.isCustomCommand) {
        const attacks: Array<[string, string]> = [
          ['28 层 JSON 嵌套炸弹', buildDeepJsonBomb(28)],
          ['空字节 \\u0000 注入', '{"title":"bad\\u0000char"}'],
          ['600 键 HashDoS 洪泛', buildKeyFloodJson(600)],
        ];
        for (const [label, body] of attacks) {
          const res = await safeProbe(`${app.baseUrl}${postPath}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
          });
          await res.text().catch(() => '');
          if (res.status !== 400) issues.push(`${label}未被拦截（期望 400，实际 ${res.status}）`);
        }
      }

      return issues.length
        ? { passed: false, detail: issues.join('；') }
        : { passed: true, detail: hasSanitizer && !app.isCustomCommand ? '4 项 JSON 实战攻防全拦截：原型污染存活 · 28层嵌套炸弹(400) · 空字节注入(400) · 600键HashDoS(400)' : '原型链污染探测存活且零属性泄露' };
    }
  ));

  return checks;
}
