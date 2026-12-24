import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildGateReviewDigest } from '../src/core/orchestration/gate-digest.js';
import { restoreFrozenSpecIfTampered } from '../src/core/orchestration/stage-s4-heal.js';
import { inspectStageContractQuality } from '../src/core/orchestration/test-contract-validators.js';
import {
  assessRequirementForks,
  formatSelectedForkDirectives,
} from '../src/core/profiles/requirement-forks.js';

function makeTmpDir(prefix = 'ff-req-forks-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Red-Light Requirement Forks, SPEC Freeze & Auto-Assumptions', () => {
  it('assessRequirementForks stays green for explicit prompts and flags <=3 red forks for ambiguous ones', () => {
    const clear = assessRequirementForks({
      requirement: '用 Vue 3 做一个免登录纯前端个人博客展示站',
      requestedProfileId: 'web-fullstack',
      targetType: 'web',
    });
    expect(clear.level).toBe('green');
    expect(clear.forks).toEqual([]);
    expect(clear.defaultAssumptionsZh.length).toBeGreaterThanOrEqual(3);

    const brief = assessRequirementForks({
      requirement: '做个记账软件',
      requestedProfileId: 'auto',
    });
    expect(brief.level).toBe('red');
    expect(brief.forks.length).toBeGreaterThanOrEqual(2);
    expect(brief.forks.length).toBeLessThanOrEqual(3);
    expect(brief.forks.map((f) => f.id)).toContain('carrier');
    expect(brief.forks.map((f) => f.id)).toContain('data_ownership');
    for (const fork of brief.forks) {
      expect(fork.options.some((o) => o.id === fork.defaultOptionId && o.recommended)).toBe(true);
    }

    const wallet = assessRequirementForks({
      requirement: '做一个虚拟币钱包 App',
      requestedProfileId: 'mobile-expo',
      targetType: 'mobile',
    });
    expect(wallet.forks.map((f) => f.id)).toContain('security_money');

    const shop = assessRequirementForks({
      requirement: '做一个在线咖啡商城网站',
      requestedProfileId: 'web-fullstack',
      targetType: 'web',
    });
    expect(shop.forks.map((f) => f.id)).toContain('external_payment');
  });

  it('formatSelectedForkDirectives uses defaults and respects custom user selections', () => {
    const assessment = assessRequirementForks({ requirement: '做个记账软件', requestedProfileId: 'auto' });
    const defaultsOnly = formatSelectedForkDirectives(assessment, {});
    expect(defaultsOnly).toContain('Web 应用');
    expect(defaultsOnly).toContain('免登录');

    const custom = formatSelectedForkDirectives(assessment, { carrier: 'desktop', data_ownership: 'cloud-sync' });
    expect(custom).toContain('Tauri');
    expect(custom).toContain('云端多端同步');
  });

  it('restoreFrozenSpecIfTampered restores modified .pipeline/02-spec.md in Git workspace', async () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
      const specPath = path.join(ws, '.pipeline/02-spec.md');
      const original = '# Frozen Spec\n- AC-1: balance >= 0\n';
      fs.writeFileSync(specPath, original, 'utf8');
      execFileSync('git', ['init'], { cwd: ws, stdio: 'pipe' });
      execFileSync('git', ['config', 'user.email', 'test@forgeflow.local'], { cwd: ws, stdio: 'pipe' });
      execFileSync('git', ['config', 'user.name', 'ForgeFlow Test'], { cwd: ws, stdio: 'pipe' });
      execFileSync('git', ['add', '.'], { cwd: ws, stdio: 'pipe' });
      execFileSync('git', ['commit', '-m', 'freeze spec'], { cwd: ws, stdio: 'pipe' });

      expect(await restoreFrozenSpecIfTampered(ws)).toBe(false);

      fs.writeFileSync(specPath, '# Tampered Spec\n', 'utf8');
      expect(await restoreFrozenSpecIfTampered(ws)).toBe(true);
      expect(fs.readFileSync(specPath, 'utf8')).toBe(original);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('inspectStageContractQuality checks 4-state UI flows and business invariants on S2_ARCH_DB', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'DESIGN.md'), '# Design Tokens\n', 'utf8');
      fs.writeFileSync(
        path.join(ws, '.pipeline/02-spec.md'),
        '# Spec\n## API\nCREATE TABLE items (id TEXT PRIMARY KEY);\n## Security\nCSP + XSS\n## AC\n- AC-1: creates item\n',
        'utf8'
      );
      const missing = inspectStageContractQuality({
        stageId: 'S2_ARCH_DB',
        workspacePath: ws,
        requirement: '做一个团队看板网站',
        targetType: 'web',
      });
      expect(missing.some((m) => m.includes('全状态'))).toBe(true);
      expect(missing.some((m) => m.includes('不变量'))).toBe(true);

      fs.writeFileSync(
        path.join(ws, '.pipeline/02-spec.md'),
        [
          '# Spec',
          '## API\nCREATE TABLE items (id TEXT PRIMARY KEY);',
          '## 业务不变量\n- 余额 >= 0，唯一约束',
          '## 全状态交互流\n- 空态 / 加载态 / 报错态 / 断网态',
          '## Security\nCSP + XSS',
          '## AC\n- AC-1: Given valid input, When POST /api/items, Then 201',
        ].join('\n'),
        'utf8'
      );
      const ok = inspectStageContractQuality({
        stageId: 'S2_ARCH_DB',
        workspacePath: ws,
        requirement: '做一个团队看板网站',
        targetType: 'web',
      });
      expect(ok).toEqual([]);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('buildGateReviewDigest extracts autoAssumptions from PRD heading or falls back to defaults', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'DESIGN.md'), '# Design Tokens\n', 'utf8');
      fs.writeFileSync(
        path.join(ws, '.pipeline/01-prd.md'),
        '# PRD\n## 默认假设表 (Auto-Assumptions)\n- 金额保留 2 位小数\n- 列表默认每页 20 条\n',
        'utf8'
      );
      const digest = buildGateReviewDigest(ws, '做个记账软件', 'web', null, null, null, 0);
      expect(digest?.autoAssumptions).toEqual(['金额保留 2 位小数', '列表默认每页 20 条']);

      fs.writeFileSync(path.join(ws, '.pipeline/01-prd.md'), '# PRD\nSimple app\n', 'utf8');
      const fallback = buildGateReviewDigest(ws, '做个记账软件', 'web', null, null, null, 0);
      expect(fallback?.autoAssumptions?.length).toBeGreaterThanOrEqual(3);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
