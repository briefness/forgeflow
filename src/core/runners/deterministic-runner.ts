import fs from 'node:fs';
import path from 'node:path';
import type { TargetType, TaskSlice } from '../types.js';
import type { AgentRunner, AgentTaskContext, AgentTaskResult, RunnerInfo } from './types.js';
import { resolveFrameworkPlan } from '../profiles/framework-catalog.js';
import { deriveUxExpansionForRequirement } from './cli-runner.js';

const ZERO_USAGE = { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };

function writeWorkspaceFile(ws: string, rel: string, content: string): string {
  const full = path.join(ws, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return rel;
}

function buildAcceptanceTest(target: TargetType): string {
  if (target === 'mobile') {
    return `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport os from 'node:os';\nimport path from 'node:path';\nimport { openMobileDb, createRecord, listRecords } from '../backend/src/store.mjs';\n\ntest('AC-1: initializes mobile database schema and supports read queries', () => {\n  const db = openMobileDb(path.join(os.tmpdir(), \`ff-ac1-mobile-\${Date.now()}-\${Math.random()}.sqlite\`));\n  assert.ok(Array.isArray(listRecords(db)));\n  db.close();\n});\n\ntest('AC-2: creates and reads persistent mobile records', () => {\n  const db = openMobileDb(path.join(os.tmpdir(), \`ff-ac-mobile-\${Date.now()}-\${Math.random()}.sqlite\`));\n  const created = createRecord(db, '  Daily Check-in  ');\n  assert.equal(created.title, 'Daily Check-in');\n  assert.equal(created.status, 'synced');\n  assert.equal(listRecords(db)[0].id, created.id);\n  db.close();\n});\n\ntest('AC-3: rejects empty title and enforces max length <= 120', () => {\n  const db = openMobileDb(path.join(os.tmpdir(), \`ff-ac-mobile-val-\${Date.now()}-\${Math.random()}.sqlite\`));\n  assert.throws(() => createRecord(db, '   '), /VALIDATION_ERROR/);\n  assert.throws(() => createRecord(db, 'x'.repeat(121)), /VALIDATION_ERROR/);\n  db.close();\n});\n\ntest('AC-4: stores SQL injection payloads safely via parameterized queries', () => {\n  const db = openMobileDb(path.join(os.tmpdir(), \`ff-ac4-mobile-\${Date.now()}-\${Math.random()}.sqlite\`));\n  const payload = "test'); DROP TABLE mobile_records; --";\n  const created = createRecord(db, payload);\n  assert.equal(created.title, payload);\n  assert.equal(listRecords(db).length, 1);\n  db.close();\n});\n`;
  }
  if (target === 'api') {
    return `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport os from 'node:os';\nimport path from 'node:path';\nimport { openServiceDb, createJob, listJobs } from '../src/repository.mjs';\n\ntest('AC-1: initializes API database schema and supports read queries', () => {\n  const db = openServiceDb(path.join(os.tmpdir(), \`ff-ac1-api-\${Date.now()}-\${Math.random()}.sqlite\`));\n  assert.ok(Array.isArray(listJobs(db)));\n  db.close();\n});\n\ntest('AC-2: creates and reads persistent API jobs', () => {\n  const db = openServiceDb(path.join(os.tmpdir(), \`ff-ac-api-\${Date.now()}-\${Math.random()}.sqlite\`));\n  const created = createJob(db, '  nightly-sync  ', { retry: 3 });\n  assert.equal(created.name, 'nightly-sync');\n  assert.equal(created.status, 'queued');\n  assert.equal(listJobs(db)[0].payload.retry, 3);\n  db.close();\n});\n\ntest('AC-3: rejects empty job name and enforces max length <= 120', () => {\n  const db = openServiceDb(path.join(os.tmpdir(), \`ff-ac-api-val-\${Date.now()}-\${Math.random()}.sqlite\`));\n  assert.throws(() => createJob(db, '   '), /VALIDATION_ERROR/);\n  assert.throws(() => createJob(db, 'j'.repeat(121)), /VALIDATION_ERROR/);\n  db.close();\n});\n\ntest('AC-4: stores SQL injection payloads safely via parameterized queries', () => {\n  const db = openServiceDb(path.join(os.tmpdir(), \`ff-ac4-api-\${Date.now()}-\${Math.random()}.sqlite\`));\n  const payload = "job'); DROP TABLE jobs; --";\n  const created = createJob(db, payload, { safe: true });\n  assert.equal(created.name, payload);\n  assert.equal(listJobs(db).length, 1);\n  db.close();\n});\n`;
  }
  return `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport os from 'node:os';\nimport path from 'node:path';\nimport { openAppDb, createItem, listItems } from '../src/domain.mjs';\n\ntest('AC-1: initializes web database schema and supports read queries', () => {\n  const db = openAppDb(path.join(os.tmpdir(), \`ff-ac1-web-\${Date.now()}-\${Math.random()}.sqlite\`));\n  assert.ok(Array.isArray(listItems(db)));\n  db.close();\n});\n\ntest('AC-2: creates and reads persistent domain items with audit log', () => {\n  const db = openAppDb(path.join(os.tmpdir(), \`ff-ac-web-\${Date.now()}-\${Math.random()}.sqlite\`));\n  const created = createItem(db, '  Launch Feature  ', { priority: 'high' });\n  assert.equal(created.title, 'Launch Feature');\n  assert.equal(created.status, 'active');\n  assert.equal(listItems(db)[0].payload.priority, 'high');\n  db.close();\n});\n\ntest('AC-3: rejects empty title and enforces max length <= 120', () => {\n  const db = openAppDb(path.join(os.tmpdir(), \`ff-ac-web-val-\${Date.now()}-\${Math.random()}.sqlite\`));\n  assert.throws(() => createItem(db, '   '), /VALIDATION_ERROR/);\n  assert.throws(() => createItem(db, 'a'.repeat(121)), /VALIDATION_ERROR/);\n  db.close();\n});\n\ntest('AC-4: stores SQL injection payloads safely via parameterized queries', () => {\n  const db = openAppDb(path.join(os.tmpdir(), \`ff-ac4-web-\${Date.now()}-\${Math.random()}.sqlite\`));\n  const payload = "item'); DROP TABLE items; --";\n  const created = createItem(db, payload, { safe: true });\n  assert.equal(created.title, payload);\n  assert.equal(listItems(db).length, 1);\n  db.close();\n});\n`;
}

export class DeterministicRunner implements AgentRunner {
  readonly info: RunnerInfo = {
    id: 'builtin-sandbox',
    name: 'Built-in Sandbox Runner (Deterministic)',
    kind: 'builtin',
    available: true,
    description: '零外部 Key 立即可跑通完整 6 阶段、安全扫描、数据库迁移、锁定测试防作弊、真实 Bug 自动修复与 Git 留痕',
    detail: '本地即时执行（$0 成本），适合验证流水线机制与离线演练',
  };

  async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
    if (ctx.signal?.aborted) throw new Error('RUN_CANCELLED');
    const ws = ctx.workspacePath;
    const target = ctx.profile.targetType;
    const plan = resolveFrameworkPlan({ requirement: ctx.requirement, targetType: target, preferences: ctx.stackPreferences });
    const stackSummary = `${plan.frontend.shortName} + ${plan.cssLibrary.shortName} + ${plan.uiLibrary.shortName} + ${plan.backend.shortName} + ${plan.database.shortName}`;
    const ux = deriveUxExpansionForRequirement(ctx.requirement, target);

    if (ctx.stageId === 'S1_PRD_STACK') {
      const files = [
        writeWorkspaceFile(ws, '.pipeline/01-prd.md', [
          `# ${ctx.projectName} — 产品需求文档 (Iteration v${ctx.iterationNo})`,
          '', '## 业务需求', ctx.requirement,
          ctx.changeRequest ? `\n## 本次迭代变更\n${ctx.changeRequest}` : '',
          ctx.humanFeedback ? `\n## 人工审阅意见\n${ctx.humanFeedback}` : '',
          '', '## 验收标准 (AC)',
          '- AC-1: GET /api/health 与核心只读接口返回 200',
          '- AC-2: 核心领域写入、查询、状态流转持久化闭环',
          '- AC-3: 空输入与超长输入 (>120 字符) 返回 400 VALIDATION_ERROR',
          '- AC-4: 满足零 DOM XSS、严格 CSP、参数化 SQL 与性能底线',
          '', '## 体验自动补全 (UX Experience Completions)',
          ...ux.uxCompletions.map((c) => `- ${c}`),
          '', '## 首期克制边界 (Restrained Non-Goals)',
          ...ux.restrainedNonGoals.map((n) => `- ${n}`),
        ].join('\n') + '\n'),
        writeWorkspaceFile(ws, '.pipeline/stack.json', `${JSON.stringify({
          profileId: ctx.profile.id,
          targetType: target,
          frontendFramework: plan.frontend.id,
          backendFramework: plan.backend.id,
          database: plan.database.id,
          databaseChoice: plan.database.id,
          cssLibrary: plan.cssLibrary.id,
          uiLibrary: plan.uiLibrary.id,
          architecturePattern: plan.architecture.id,
          summaryLine: stackSummary,
        }, null, 2)}\n`),
      ];
      return { summary: `完成 v${ctx.iterationNo} 需求拆解并选定 ${ctx.profile.name} (${ctx.profile.id})`, filesWritten: files, rawOutput: `Generated PRD and stack contract for ${ctx.profile.id}`, usage: ZERO_USAGE };
    }

    if (ctx.stageId === 'S2_ARCH_DB') {
      if (ctx.role === 'creative-director') {
        return { summary: '内置确定性沙箱设计流程由 design-system 引擎接管', filesWritten: [], rawOutput: '', usage: ZERO_USAGE };
      }
      const schemaSql = target === 'mobile'
        ? "CREATE TABLE IF NOT EXISTS mobile_records (id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'synced', created_at TEXT NOT NULL);\n"
        : target === 'api'
          ? "CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, name TEXT NOT NULL, payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', created_at TEXT NOT NULL);\n"
          : "CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, title TEXT NOT NULL, payload_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL);\nCREATE TABLE IF NOT EXISTS audit_events (id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL);\n";
      const files = [
        writeWorkspaceFile(ws, '.pipeline/02-spec.md', [
          `# ${ctx.projectName} — 系统架构与技术规格 (v${ctx.iterationNo})`,
          '',
          `- Stack: ${stackSummary}`,
          `- Architecture: ${plan.architecture.id} (${plan.architecture.name})`,
          '',
          '## API & Data Contracts',
          '- Probe: `GET /api/health` -> `{ status: "ok" }`',
          '- Schema: `.pipeline/schema.sql` (parameterized SQL queries only)',
          '',
          '## Security & Architecture',
          `- Security: Parameterized SQL, Strict CSP, zero DOM XSS, path-traversal guard, rate limiting, and audit trail.`,
          ...(plan.architecture.id === 'financial-zero-trust-ledger'
            ? ['- Financial Ledger: Double-entry ledger, `Idempotency-Key`, ACID transactions, and immutable audit trail.']
            : []),
          '',
          '## Acceptance Criteria',
          '- AC-1: GET /api/health 与核心只读接口返回 200',
          '- AC-2: 核心领域写入、查询、状态流转持久化闭环',
          '- AC-3: 空输入与超长输入 (>120 字符) 返回 400 VALIDATION_ERROR',
          '- AC-4: 满足零 DOM XSS、严格 CSP、参数化 SQL 与性能底线',
          ctx.humanFeedback ? `\n## 人工审阅反馈\n${ctx.humanFeedback}` : '',
        ].filter(Boolean).join('\n') + '\n'),
        writeWorkspaceFile(ws, '.pipeline/schema.sql', schemaSql),
      ];
      return { summary: `完成 v${ctx.iterationNo} 系统架构、数据库 DDL 与 4 条可量化验收标准`, filesWritten: files, rawOutput: 'Generated 02-spec.md and schema.sql', usage: ZERO_USAGE };
    }

    if (ctx.stageId === 'S3_TASKS_TESTS') {
      const starterEntry = target === 'mobile' ? 'backend/src/store.mjs' : target === 'api' ? 'src/repository.mjs' : 'src/domain.mjs';
      if (!fs.existsSync(path.join(ws, starterEntry))) {
        const discovered: string[] = [];
        for (const dir of ['tests', 'test', '__tests__']) {
          const abs = path.join(ws, dir);
          if (!fs.existsSync(abs)) continue;
          for (const ent of fs.readdirSync(abs)) {
            if (/\.(?:test|spec)\.[a-z]+$|_test\.go$|^test_.*\.py$/i.test(ent)) discovered.push(`${dir}/${ent}`);
          }
        }
        const tasks: TaskSlice[] = [{
          id: `SLICE-V${ctx.iterationNo}-1`,
          title: ctx.changeRequest ? `存量仓库迭代变更：${ctx.changeRequest.slice(0, 40)}` : '存量仓库需求验证与增量交付',
          scope: target === 'mobile' ? 'mobile' : 'backend',
          description: ctx.changeRequest || ctx.requirement,
          acceptanceCriteria: ['AC-1', 'AC-2', 'AC-3', 'AC-4'],
          testFiles: discovered.slice(0, 10),
        }];
        const written = [writeWorkspaceFile(ws, '.pipeline/03-tasks.json', `${JSON.stringify({ iterationNo: ctx.iterationNo, tasks }, null, 2)}\n`)];
        return { summary: `存量仓库模式：已生成 v${ctx.iterationNo} 任务切片并锁定 ${tasks[0]?.testFiles.length ?? 0} 个已有测试文件`, filesWritten: written, rawOutput: 'Brownfield task slice & test lock ready', usage: ZERO_USAGE };
      }

      const tasks: TaskSlice[] = [{
        id: `SLICE-V${ctx.iterationNo}-1`,
        title: target === 'mobile' ? '移动端数据存储与接口校验闭环' : target === 'api' ? '微服务数据持久化与契约校验闭环' : '核心领域数据模型与 API 校验闭环',
        scope: target === 'mobile' ? 'mobile' : 'backend',
        description: ctx.changeRequest ? `迭代变更：${ctx.changeRequest}` : '完成数据库迁移、核心 CRUD 与输入长度/空值校验，通过安全扫描、锁定测试与 E2E 冒烟。',
        acceptanceCriteria: ['AC-1', 'AC-2', 'AC-3', 'AC-4'],
        testFiles: ['tests/acceptance.test.mjs'],
      }];
      const written = [
        writeWorkspaceFile(ws, 'tests/acceptance.test.mjs', buildAcceptanceTest(target)),
        writeWorkspaceFile(ws, '.pipeline/03-tasks.json', `${JSON.stringify({ iterationNo: ctx.iterationNo, tasks }, null, 2)}\n`),
      ];
      return { summary: `已生成 v${ctx.iterationNo} 任务切片并锁定 ${tasks[0]?.testFiles.length ?? 1} 个验收测试文件`, filesWritten: written, rawOutput: 'Locked acceptance tests ready', usage: ZERO_USAGE };
    }

    if (ctx.stageId === 'S4_BUILD_HEAL') {
      const targetFile = target === 'mobile' ? 'backend/src/store.mjs' : target === 'api' ? 'src/repository.mjs' : 'src/domain.mjs';
      const absTarget = path.join(ws, targetFile);
      if (ctx.role !== 'repair-engineer') {
        return { summary: `完成切片 ${ctx.slice?.id ?? 'SLICE-1'} 初始实现，准备进入安全扫描与 L1/L2/L3 门禁`, filesWritten: [], rawOutput: `Initial implementation ready in ${targetFile}`, usage: ZERO_USAGE };
      }
      if (!fs.existsSync(absTarget)) {
        return { summary: `存量仓库模式 (${targetFile} 不存在)：请切换真实 LLM/CLI Runner 执行业务代码修复`, rootCause: 'Builtin deterministic sandbox 仅支持内置模板自动补丁，存量仓库修复需接入真实模型 Runner。', filesWritten: [], rawOutput: 'Skipped starter patch on brownfield repository', usage: ZERO_USAGE };
      }
      const raw = fs.readFileSync(absTarget, 'utf8');
      if (!raw.includes('<= 120 chars')) {
        const re = target === 'api'
          ? /(if\s*\(!(\w+)\)\s*(?:\{\s*throw new Error\('VALIDATION_ERROR: job name is required'\);\s*\}|throw new Error\('VALIDATION_ERROR: job name is required'\);))/
          : /(if\s*\(!(\w+)\)\s*(?:\{\s*throw new Error\('VALIDATION_ERROR: title is required'\);\s*\}|throw new Error\('VALIDATION_ERROR: title is required'\);))/;
        const m = raw.match(re);
        if (m?.[1] && m[2]) {
          const varName = m[2];
          const field = target === 'api' ? 'job name' : 'title';
          const patched = raw.replace(
            m[1],
            `${m[1]}\n  if (${varName}.length > 120) {\n    throw new Error('VALIDATION_ERROR: ${field} must be <= 120 chars');\n  }`
          );
          fs.writeFileSync(absTarget, patched, 'utf8');
        }
      }
      return {
        summary: `已修复 ${targetFile} 的 AC-3 超长输入校验边界`,
        rootCause: '领域层校验函数仅拦截空字符串，缺少 AC-3 要求的最大长度 120 字符边界检查，导致超长输入未抛出 VALIDATION_ERROR。',
        filesWritten: [targetFile],
        rawOutput: `Patched ${targetFile} with max-length validation guard`,
        usage: ZERO_USAGE,
      };
    }

    if (ctx.role === 'code-reviewer') {
      return { summary: '独立对抗式审查就绪（规则引擎全量扫描）', filesWritten: [], rawOutput: JSON.stringify({ approved: true, summary: '未发现额外语义级高危漏洞', findings: [] }), usage: ZERO_USAGE };
    }

    if (ctx.stageId === 'S5_STAGE_VERIFY') {
      const written = writeWorkspaceFile(ws, '.pipeline/04-verify.md', `# ${ctx.projectName} — 预发验收报告 (v${ctx.iterationNo})\n\n- 状态: 通过 L1/L2/L3 与运行态验收。\n`);
      return { summary: `生成 v${ctx.iterationNo} 预发验收报告 .pipeline/04-verify.md`, filesWritten: [written], rawOutput: 'Generated 04-verify.md', usage: ZERO_USAGE };
    }

    const written = writeWorkspaceFile(ws, '.pipeline/05-production.md', `# ${ctx.projectName} — 生产发布验收报告 (v${ctx.iterationNo})\n\n- 状态: 已通过健康探针与生产发布检查。\n`);
    return { summary: `v${ctx.iterationNo} 生产发布与健康探针验证通过`, filesWritten: [written], rawOutput: 'Generated 05-production.md', usage: ZERO_USAGE };
  }
}
