import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isPlatformGeneratedDesignFile, runAntiSlopAudit } from '../src/core/design/storage.js';
import { computeS5FailureFingerprint } from '../src/core/orchestration/stage-handlers.js';
import {
  evaluateWorkspaceQuality,
  formatQualityGateFailure,
  type QualityScorecard,
} from '../src/core/quality-gate.js';
import type { CodeReviewReport } from '../src/core/code-reviewer.js';
import type { RuntimeVerificationReport } from '../src/core/runtime-verifier.js';

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe('Quality Gate Platform-File Isolation & S5 Fingerprint Completeness', () => {
  it('ignores read-only motion-kit.css and :hover will-change rules while flagging >6 resting will-change rules', () => {
    const ws = makeTmp('ff-qgate-wc-');
    fs.mkdirSync(path.join(ws, 'public'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });

    const hoverRules = Array.from({ length: 8 }, (_, i) => `.el-${i}:hover { will-change: transform; }`).join('\n');
    fs.writeFileSync(path.join(ws, 'public/motion-kit.css'), Array.from({ length: 9 }, (_, i) => `.kit-${i} { will-change: transform; }`).join('\n'), 'utf8');
    fs.writeFileSync(path.join(ws, 'public/styles.css'), hoverRules, 'utf8');
    expect(runAntiSlopAudit(ws)).toEqual([]);

    const restingRules = Array.from({ length: 8 }, (_, i) => `.card-${i} { will-change: transform; }`).join('\n');
    fs.writeFileSync(path.join(ws, 'public/styles.css'), restingRules, 'utf8');
    const hits = runAntiSlopAudit(ws);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.rule).toBe('PERF_WILL_CHANGE_OVERALLOCATION');
    expect(hits[0]!.file).toBe('public/styles.css');
  });

  it('exempts inactive public/ snapshot on pure Expo RN workspaces and caps non-blocking warning deductions while keeping blockers fatal', () => {
    const ws = makeTmp('ff-qgate-rn-');
    fs.mkdirSync(path.join(ws, 'app/src/screens'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'public'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.maestro'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'migrations'), { recursive: true });

    fs.writeFileSync(path.join(ws, 'migrations/001.sql'), 'CREATE TABLE items (id TEXT PRIMARY KEY);', 'utf8');
    fs.writeFileSync(path.join(ws, 'app/app.json'), '{"expo":{"name":"Demo"}}', 'utf8');
    fs.writeFileSync(path.join(ws, '.maestro/smoke-flow.yaml'), '- launchApp\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'app/App.tsx'), 'export default function App(){ return null; }\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'public/motion-kit.css'), Array.from({ length: 9 }, (_, i) => `.k${i}{will-change:transform;}`).join('\n'), 'utf8');
    fs.writeFileSync(path.join(ws, 'public/prototype-runtime.js'), 'function big() {\n' + '  const x = 1;\n'.repeat(200) + '}\n', 'utf8');
    expect(isPlatformGeneratedDesignFile('public/prototype-runtime.js', ws)).toBe(true);
    expect(isPlatformGeneratedDesignFile('public/motion-kit.css', ws)).toBe(true);
    expect(isPlatformGeneratedDesignFile('public/styles.css', ws)).toBe(true);

    // 220-line declarative TSX screen should pass cleanly without false OVERSIZED_FUNCTION (>260 threshold)
    const screenBody = 'export function HomeScreen() {\n' + '  const line = 1;\n'.repeat(200) + '  return null;\n}\n';
    fs.writeFileSync(path.join(ws, 'app/src/screens/HomeScreen.tsx'), screenBody, 'utf8');

    const clean = evaluateWorkspaceQuality(ws, 'mobile');
    expect(clean.blockers).toHaveLength(0);
    expect(clean.passed).toBe(true);
    expect(clean.overallScore).toBeGreaterThanOrEqual(80);
    expect(clean.warnings.some((w) => w.file.startsWith('public/'))).toBe(false);

    // Real blocker must still immediately fail quality gate
    fs.writeFileSync(path.join(ws, 'app/src/screens/HomeScreen.tsx'), `${screenBody}// TODO: finish\n`, 'utf8');
    const blocked = evaluateWorkspaceQuality(ws, 'mobile');
    expect(blocked.passed).toBe(false);
    expect(blocked.blockers.some((b) => b.rule === 'NO_PLACEHOLDER_TODO')).toBe(true);
  });

  it('never produces empty error text or 0-item fingerprint when S5 quality score fails with 0 blockers', () => {
    const sc: QualityScorecard = {
      generatedAt: new Date().toISOString(),
      passed: false,
      overallScore: 72,
      codeQualityScore: 35,
      acCoveragePercent: 100,
      productReadinessScore: 90,
      specAcIds: [],
      coveredAcIds: [],
      missingAcIds: [],
      blockers: [],
      warnings: [
        { severity: 'warning', category: 'code_quality', file: 'src/a.ts', rule: 'LARGE_MODULE', detail: 'too long' },
        { severity: 'warning', category: 'product_readiness', file: 'src/b.css', rule: 'PERF_WILL_CHANGE_OVERALLOCATION', detail: 'too many' },
      ],
    };
    const msg = formatQualityGateFailure(sc);
    expect(msg).toContain('LARGE_MODULE');
    expect(msg).toContain('src/a.ts');
    expect(msg.endsWith('：')).toBe(false);

    const mockVerify = { passed: true, checks: [], scenarioResults: [] } as unknown as RuntimeVerificationReport;
    const mockReview = { approved: true, findings: [] } as unknown as CodeReviewReport;
    const fp1 = computeS5FailureFingerprint(mockVerify, sc, mockReview);
    expect(fp1.keyCount).toBe(2);

    const fpEmpty = computeS5FailureFingerprint(mockVerify, { ...sc, warnings: [] }, mockReview);
    expect(fpEmpty.keyCount).toBe(1);
  });
});
