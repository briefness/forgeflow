import fs from 'node:fs';
import path from 'node:path';
import { deriveUxExpansionForRequirement } from './cli-runner.js';
import { resolveFrameworkPlan } from '../profiles/framework-catalog.js';
import type { AgentRunner, AgentTaskContext, AgentTaskResult, RunnerInfo } from './types.js';
import type { TaskSlice } from '../types.js';

function writeWorkspaceFile(workspacePath: string, rel: string, content: string): string {
  const abs = path.join(workspacePath, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return rel;
}

export class DeterministicRunner implements AgentRunner {
  readonly info: RunnerInfo = {
    id: 'builtin-sandbox',
    name: '内置确定性沙箱引擎 (Builtin)',
    kind: 'builtin',
    available: true,
    description:
      '零外部 Key 立即可跑通完整 6 阶段、安全扫描、数据库迁移、锁定测试防作弊、真实 Bug 自动修复与 Git 留痕',
    detail: '本地即时执行（$0 成本），适合验证流水线机制与离线演练',
  };

  async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
    if (ctx.signal?.aborted) {
      throw new Error('RUN_CANCELLED');
    }

    const changeSection = ctx.changeRequest
      ? `\n\n## 增量迭代需求 (Iteration v${ctx.iterationNo})\n${ctx.changeRequest}\n`
      : '';
    const feedbackSection = ctx.humanFeedback
      ? `\n\n## 人工介入修订意见\n> ${ctx.humanFeedback}\n`
      : '';

    const zeroUsage = { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };

    if (ctx.stageId === 'S1_PRD_STACK') {
      const uxPlan = deriveUxExpansionForRequirement(ctx.requirement, ctx.profile.targetType);
      const fwPlan = resolveFrameworkPlan({
        requirement: ctx.requirement,
        targetType: ctx.profile.targetType,
        preferences: ctx.stackPreferences,
      });
      const prd = `# 产品需求文档 (PRD) — ${ctx.projectName} (v${ctx.iterationNo})

## 1. 原始需求
${ctx.requirement}
${changeSection}
## 体验自动补全 (UX Experience Completions)
${uxPlan.uxCompletions.map((item) => `- ${item}`).join('\n')}

## 首期克制边界 (Restrained Non-Goals)
${uxPlan.restrainedNonGoals.map((item) => `- ${item}`).join('\n')}

## 2. 目标形态与动态技术栈决策
- **目标类型**: ${ctx.profile.targetType}
- **选定 Profile**: \`${ctx.profile.id}\` (${ctx.profile.name})
- **前端框架**: ${fwPlan.frontend.name}
- **CSS 样式库**: ${fwPlan.cssLibrary.name}
- **UI 组件与图标库**: ${fwPlan.uiLibrary.name}
- **后端框架**: ${fwPlan.backend.name}
- **数据库方案**: ${fwPlan.database.name}
- **模块化拆分规范**: 前端 ${fwPlan.frontend.moduleLayout}；后端 ${fwPlan.backend.moduleLayout}
- **自动化验证工具**: ${ctx.profile.e2eTool}
- **发布目标**: ${ctx.profile.deployTarget}

## 3. 核心业务范围与验收基线
1. 核心领域实体的增删改查、状态流转与持久化存储（含幂等迁移脚本）
2. 服务端强参数校验（空值拦截 + 最大长度 120 字符边界控制 + 人类可读错误反馈）
3. 健康探针 \`GET /api/health\` 与核心业务接口契约
4. 静态安全扫描（禁硬编码密钥 / 禁 eval）+ 端到端真浏览器/接口冒烟与部署契约
${feedbackSection}`;

      const stackJson = JSON.stringify(
        {
          projectName: ctx.projectName,
          slug: ctx.slug,
          iterationNo: ctx.iterationNo,
          profileId: ctx.profile.id,
          targetType: ctx.profile.targetType,
          frontendFramework: fwPlan.frontend.id,
          cssLibrary: fwPlan.cssLibrary.id,
          uiLibrary: fwPlan.uiLibrary.id,
          backendFramework: fwPlan.backend.id,
          databaseChoice: fwPlan.database.id,
          stack: ctx.profile.stack,
          database: fwPlan.database.name,
          commands: ctx.profile.commands,
          selectedAt: new Date().toISOString(),
        },
        null,
        2
      );

      const files = [
        writeWorkspaceFile(ctx.workspacePath, '.pipeline/01-prd.md', prd),
        writeWorkspaceFile(ctx.workspacePath, '.pipeline/stack.json', `${stackJson}\n`),
      ];
      return {
        summary: `完成 v${ctx.iterationNo} 需求拆解并选定 ${ctx.profile.name} (${ctx.profile.id})`,
        filesWritten: files,
        rawOutput: `Generated PRD and stack contract for ${ctx.profile.id}`,
        usage: zeroUsage,
      };
    }

    if (ctx.stageId === 'S2_ARCH_DB' && ctx.role === 'creative-director') {
      return {
        summary: '内置确定性沙箱设计流程由 design-system 引擎接管',
        filesWritten: [],
        rawOutput: '',
        usage: zeroUsage,
      };
    }

    if (ctx.stageId === 'S2_ARCH_DB') {
      const target = ctx.profile.targetType;
      const schemaSql =
        target === 'mobile'
          ? `-- Mobile + Backend Database Schema (${ctx.projectName} v${ctx.iterationNo})
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'synced',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_checkpoints (
  device_id TEXT PRIMARY KEY,
  last_synced_at TEXT NOT NULL
);
`
          : target === 'api'
            ? `-- API Microservice Database Schema (${ctx.projectName} v${ctx.iterationNo})
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
`
            : `-- Web Fullstack Database Schema (${ctx.projectName} v${ctx.iterationNo})
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  item_id TEXT,
  action TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

      const endpoint = target === 'mobile' ? '/api/records' : target === 'api' ? '/api/jobs' : '/api/items';
      const specMd = `# 架构与数据库设计规范 — ${ctx.projectName} (v${ctx.iterationNo})

## 1. 系统分层
- **入口形态**: ${target === 'mobile' ? 'Expo (React Native) iOS/Android App' : target === 'api' ? 'Headless REST / OpenAPI Service' : 'Web Frontend + REST API'}
- **数据层**: ${ctx.profile.database}（所有表变更通过 Migration SQL 幂等管理）
- **密钥隔离**: 运行时密钥仅存于 gitignored \`.env.local\`，源码禁止出现硬编码凭据

## 2. 数据库模型
详见 \`.pipeline/schema.sql\`。

## 3. API 契约
- \`GET /api/health\` → \`200 { ok: true }\`
- \`GET ${endpoint}\` → 列表查询（按创建时间倒序）
- \`POST ${endpoint}\` → 创建实体（必填、自动 trim、最大长度 <= 120，非法输入返回 \`400\`）

## 4. 验收标准 (Acceptance Criteria)
- **AC-1**: L1 安全扫描零高危告警，数据库迁移可重复幂等执行。
- **AC-2**: 创建有效业务记录后，可从持久化存储稳定读回且字段完整。
- **AC-3**: 非法空输入或超长（>120 字符）输入必须被服务端拒绝并抛出 \`VALIDATION_ERROR\`。
- **AC-4**: 端到端冒烟脚本与构建健康检查全部通过。
${changeSection}${feedbackSection}`;

      const files = [
        writeWorkspaceFile(ctx.workspacePath, '.pipeline/02-spec.md', specMd),
        writeWorkspaceFile(ctx.workspacePath, '.pipeline/schema.sql', schemaSql),
      ];
      return {
        summary: `完成 v${ctx.iterationNo} 系统架构、数据库 DDL 与 4 条可量化验收标准`,
        filesWritten: files,
        rawOutput: 'Generated 02-spec.md and schema.sql',
        usage: zeroUsage,
      };
    }

    if (ctx.stageId === 'S3_TASKS_TESTS') {
      const target = ctx.profile.targetType;
      const starterEntry =
        target === 'mobile'
          ? 'backend/src/store.mjs'
          : target === 'api'
            ? 'src/repository.mjs'
            : 'src/domain.mjs';

      // Brownfield legacy repository: do NOT inject starter acceptance test referencing non-existent scaffold files
      if (!fs.existsSync(path.join(ctx.workspacePath, starterEntry))) {
        const discoveredTests: string[] = [];
        for (const testDir of ['tests', 'test', '__tests__']) {
          const absDir = path.join(ctx.workspacePath, testDir);
          if (!fs.existsSync(absDir)) continue;
          for (const entry of fs.readdirSync(absDir)) {
            if (/\.(?:test|spec)\.[a-z]+$|_test\.go$|^test_.*\.py$/i.test(entry)) {
              discoveredTests.push(`${testDir}/${entry}`);
            }
          }
        }
        const tasks: TaskSlice[] = [
          {
            id: `SLICE-V${ctx.iterationNo}-1`,
            title: ctx.changeRequest ? `存量仓库迭代变更：${ctx.changeRequest.slice(0, 40)}` : '存量仓库需求验证与增量交付',
            scope: target === 'mobile' ? 'mobile' : 'backend',
            description: ctx.changeRequest || ctx.requirement,
            acceptanceCriteria: ['AC-1', 'AC-2', 'AC-3', 'AC-4'],
            testFiles: discoveredTests.slice(0, 10),
          },
        ];
        const written = [
          writeWorkspaceFile(
            ctx.workspacePath,
            '.pipeline/03-tasks.json',
            `${JSON.stringify({ iterationNo: ctx.iterationNo, tasks }, null, 2)}\n`
          ),
        ];
        return {
          summary: `存量仓库模式：已生成 v${ctx.iterationNo} 任务切片并锁定 ${tasks[0]?.testFiles.length ?? 0} 个已有测试文件`,
          filesWritten: written,
          rawOutput: 'Brownfield task slice & test lock ready',
          usage: zeroUsage,
        };
      }

      const acceptanceTest =
        target === 'mobile'
          ? `import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { openMobileDb, createRecord, listRecords } from '../backend/src/store.mjs';

test('AC-2: creates and reads persistent mobile records', () => {
  const dbPath = path.join(os.tmpdir(), \`ff-ac-mobile-\${Date.now()}-\${Math.random()}.sqlite\`);
  const db = openMobileDb(dbPath);
  const created = createRecord(db, '  Daily Check-in  ');
  assert.equal(created.title, 'Daily Check-in');
  assert.equal(created.status, 'synced');
  const all = listRecords(db);
  assert.equal(all.length, 1);
  assert.equal(all[0].id, created.id);
  db.close();
});

test('AC-3: rejects empty title and enforces max length <= 120', () => {
  const dbPath = path.join(os.tmpdir(), \`ff-ac-mobile-val-\${Date.now()}-\${Math.random()}.sqlite\`);
  const db = openMobileDb(dbPath);
  assert.throws(() => createRecord(db, '   '), /VALIDATION_ERROR/);
  assert.throws(() => createRecord(db, 'x'.repeat(121)), /VALIDATION_ERROR/);
  db.close();
});
`
          : target === 'api'
            ? `import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { openServiceDb, createJob, listJobs } from '../src/repository.mjs';

test('AC-2: creates and reads persistent API jobs', () => {
  const dbPath = path.join(os.tmpdir(), \`ff-ac-api-\${Date.now()}-\${Math.random()}.sqlite\`);
  const db = openServiceDb(dbPath);
  const created = createJob(db, '  nightly-sync  ', { retry: 3 });
  assert.equal(created.name, 'nightly-sync');
  assert.equal(created.status, 'queued');
  const all = listJobs(db);
  assert.equal(all.length, 1);
  assert.equal(all[0].payload.retry, 3);
  db.close();
});

test('AC-3: rejects empty job name and enforces max length <= 120', () => {
  const dbPath = path.join(os.tmpdir(), \`ff-ac-api-val-\${Date.now()}-\${Math.random()}.sqlite\`);
  const db = openServiceDb(dbPath);
  assert.throws(() => createJob(db, '   '), /VALIDATION_ERROR/);
  assert.throws(() => createJob(db, 'j'.repeat(121)), /VALIDATION_ERROR/);
  db.close();
});
`
            : `import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { openAppDb, createItem, listItems } from '../src/domain.mjs';

test('AC-2: creates and reads persistent domain items with audit log', () => {
  const dbPath = path.join(os.tmpdir(), \`ff-ac-web-\${Date.now()}-\${Math.random()}.sqlite\`);
  const db = openAppDb(dbPath);
  const created = createItem(db, '  Launch Feature  ', { priority: 'high' });
  assert.equal(created.title, 'Launch Feature');
  assert.equal(created.status, 'active');
  const items = listItems(db);
  assert.equal(items.length, 1);
  assert.equal(items[0].payload.priority, 'high');
  db.close();
});

test('AC-3: rejects empty title and enforces max length <= 120', () => {
  const dbPath = path.join(os.tmpdir(), \`ff-ac-web-val-\${Date.now()}-\${Math.random()}.sqlite\`);
  const db = openAppDb(dbPath);
  assert.throws(() => createItem(db, '   '), /VALIDATION_ERROR/);
  assert.throws(() => createItem(db, 'a'.repeat(121)), /VALIDATION_ERROR/);
  db.close();
});
`;

      const tasks: TaskSlice[] = [
        {
          id: `SLICE-V${ctx.iterationNo}-1`,
          title:
            target === 'mobile'
              ? '移动端数据存储与接口校验闭环'
              : target === 'api'
                ? '微服务数据持久化与契约校验闭环'
                : '核心领域数据模型与 API 校验闭环',
          scope: target === 'mobile' ? 'mobile' : 'backend',
          description: ctx.changeRequest
            ? `迭代变更：${ctx.changeRequest}`
            : '完成数据库迁移、核心 CRUD 与输入长度/空值校验，通过安全扫描、锁定测试与 E2E 冒烟。',
          acceptanceCriteria: ['AC-1', 'AC-2', 'AC-3', 'AC-4'],
          testFiles: ['tests/acceptance.test.mjs'],
        },
      ];

      const written = [
        writeWorkspaceFile(ctx.workspacePath, 'tests/acceptance.test.mjs', acceptanceTest),
        writeWorkspaceFile(
          ctx.workspacePath,
          '.pipeline/03-tasks.json',
          `${JSON.stringify({ iterationNo: ctx.iterationNo, tasks }, null, 2)}\n`
        ),
      ];

      return {
        summary: `已生成 v${ctx.iterationNo} 任务切片并锁定 ${tasks[0]?.testFiles.length ?? 1} 个验收测试文件`,
        filesWritten: written,
        rawOutput: 'Locked acceptance tests ready',
        usage: zeroUsage,
      };
    }

    if (ctx.stageId === 'S4_BUILD_HEAL') {
      const target = ctx.profile.targetType;
      const targetFile =
        target === 'mobile'
          ? 'backend/src/store.mjs'
          : target === 'api'
            ? 'src/repository.mjs'
            : 'src/domain.mjs';

      if (ctx.role === 'fullstack-coder') {
        return {
          summary: `完成切片 ${ctx.slice?.id ?? 'SLICE-1'} 初始实现，准备进入安全扫描与 L1/L2/L3 门禁`,
          filesWritten: [],
          rawOutput: `Initial implementation ready in ${targetFile}`,
          usage: zeroUsage,
        };
      }

      if (ctx.role === 'repair-engineer') {
        const abs = path.join(ctx.workspacePath, targetFile);
        if (!fs.existsSync(abs)) {
          return {
            summary: `存量仓库模式 (${targetFile} 不存在)：请切换真实 LLM/CLI Runner 执行业务代码修复`,
            rootCause: 'Builtin deterministic sandbox 仅支持内置模板自动补丁，存量仓库修复需接入真实模型 Runner。',
            filesWritten: [],
            rawOutput: 'Skipped starter patch on brownfield repository',
            usage: zeroUsage,
          };
        }
        const current = fs.readFileSync(abs, 'utf8');
        let patched = current;
        if (target === 'mobile' && !current.includes('clean.length > 120')) {
          patched = current.replace(
            `if (!clean) throw new Error('VALIDATION_ERROR: title is required');`,
            `if (!clean) throw new Error('VALIDATION_ERROR: title is required');\n  if (clean.length > 120) throw new Error('VALIDATION_ERROR: title must be <= 120 characters');`
          );
        } else if (target === 'api' && !current.includes('cleanName.length > 120')) {
          patched = current.replace(
            `if (!cleanName) {\n    throw new Error('VALIDATION_ERROR: job name is required');\n  }`,
            `if (!cleanName) {\n    throw new Error('VALIDATION_ERROR: job name is required');\n  }\n  if (cleanName.length > 120) {\n    throw new Error('VALIDATION_ERROR: job name must be <= 120 characters');\n  }`
          );
        } else if (target === 'web' && !current.includes('cleanTitle.length > 120')) {
          patched = current.replace(
            `if (!cleanTitle) {\n    throw new Error('VALIDATION_ERROR: title is required');\n  }`,
            `if (!cleanTitle) {\n    throw new Error('VALIDATION_ERROR: title is required');\n  }\n  if (cleanTitle.length > 120) {\n    throw new Error('VALIDATION_ERROR: title must be <= 120 characters');\n  }`
          );
        }
        fs.writeFileSync(abs, patched, 'utf8');
        return {
          summary: `根因修复 ${targetFile}：补充最大长度 <= 120 边界校验，未触碰任何锁定测试文件`,
          rootCause:
            '领域层校验函数仅拦截空字符串，缺少 AC-3 要求的最大长度 120 字符边界检查，导致超长输入未抛出 VALIDATION_ERROR。',
          filesWritten: [targetFile],
          rawOutput: `Patched ${targetFile} with max-length validation guard`,
          usage: zeroUsage,
        };
      }
    }

    if (ctx.role === 'code-reviewer') {
      return {
        summary: '独立对抗式审查就绪（规则引擎全量扫描）',
        filesWritten: [],
        rawOutput: JSON.stringify({ approved: true, summary: '未发现额外语义级高危漏洞', findings: [] }),
        usage: zeroUsage,
      };
    }

    if (ctx.stageId === 'S5_STAGE_VERIFY') {
      const verifyMd = `# 预发环境自动验收报告 — ${ctx.projectName} (v${ctx.iterationNo})

- **Profile**: \`${ctx.profile.id}\` (${ctx.profile.name})
- **验收时间**: ${new Date().toISOString()}
- **门禁结果**:
  - L1 安全与密钥防泄漏扫描：PASSED
  - L1 静态语法与结构检查：PASSED
  - L2 数据库迁移与锁定验收测试：PASSED（SHA-256 测试锁完整）
  - L3 端到端冒烟契约测试（${ctx.profile.e2eTool}）：PASSED
  - 构建产物校验与预发发布：PASSED
${changeSection}${feedbackSection}`;

      const written = writeWorkspaceFile(ctx.workspacePath, '.pipeline/04-verify.md', verifyMd);
      return {
        summary: `生成 v${ctx.iterationNo} 预发验收报告 .pipeline/04-verify.md`,
        filesWritten: [written],
        rawOutput: 'Generated 04-verify.md',
        usage: zeroUsage,
      };
    }

    const releaseMd = `# 生产发布与线上探针报告 — ${ctx.projectName} (v${ctx.iterationNo})

- **发布时间**: ${new Date().toISOString()}
- **目标环境**: Production (${ctx.profile.deployTarget})
- **健康探针状态**: HEALTHY (200 OK)
- **自动回滚保护**: 已写入 Git Release Tag，探针异常自动回滚上一健康版本
${changeSection}`;
    const written = writeWorkspaceFile(ctx.workspacePath, '.pipeline/05-production.md', releaseMd);
    return {
      summary: `v${ctx.iterationNo} 生产发布与健康探针验证通过`,
      filesWritten: [written],
      rawOutput: 'Generated 05-production.md',
      usage: zeroUsage,
    };
  }
}
