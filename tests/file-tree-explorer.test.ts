import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceLogStore } from '../src/core/orchestration/workspace-logs.js';
import type { WorkspaceFileEntry } from '../src/core/types.js';
import {
  buildWorkspaceFileTree,
  computeSmartCollapsedDirs,
  detectSourceDomainChips,
  flattenVisibleFileTree,
  formatFileSize,
  pickPreferredInitialWorkspaceFile,
} from '../web/src/lib/file-tree.js';

const tmpDirs: string[] = [];

function makeWorkspace(files: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-tree-test-'));
  tmpDirs.push(dir);
  for (const rel of files) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, `// ${rel}\n`, 'utf8');
  }
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Source Code Explorer Tree & Noise Filtering', () => {
  it('filters internal .pipeline telemetry, locks, traces, scratch outputs, and binary files while preserving deliverables', () => {
    const ws = makeWorkspace([
      'app/App.tsx',
      'miniprogram/app.ts',
      'backend/src/server.mjs',
      '.pipeline/01-prd.md',
      '.pipeline/design-prototype.html',
      '.pipeline/design-figma.svg',
      '.pipeline/design-tokens.css',
      '.pipeline/logs/run-1.jsonl',
      '.pipeline/run-log.jsonl',
      '.pipeline/s4-progress.json',
      '.pipeline/test-lock.json',
      '.pipeline/design-prototype-lock.json',
      '.pipeline/acceptance-trace.json',
      '.pipeline/brownfield-baseline.json',
      '.pipeline/mobile-device-screenshot.png',
      '.test-output.txt',
      'app/assets/icon.png',
      'backend/app.sqlite',
      'backend/app.sqlite-wal',
    ]);

    const store = new WorkspaceLogStore();
    const entries = store.listWorkspaceFiles(ws);
    const paths = entries.map((e) => e.path);

    expect(paths).toContain('app/App.tsx');
    expect(paths).toContain('miniprogram/app.ts');
    expect(paths).toContain('backend/src/server.mjs');
    expect(paths).toContain('.pipeline/01-prd.md');
    expect(paths).toContain('.pipeline/design-prototype.html');
    expect(paths).toContain('.pipeline/design-figma.svg');
    expect(paths).toContain('.pipeline/design-tokens.css');

    expect(paths).not.toContain('.pipeline/logs/run-1.jsonl');
    expect(paths).not.toContain('.pipeline/run-log.jsonl');
    expect(paths).not.toContain('.pipeline/s4-progress.json');
    expect(paths).not.toContain('.pipeline/test-lock.json');
    expect(paths).not.toContain('.pipeline/design-prototype-lock.json');
    expect(paths).not.toContain('.pipeline/acceptance-trace.json');
    expect(paths).not.toContain('.pipeline/brownfield-baseline.json');
    expect(paths).not.toContain('.pipeline/mobile-device-screenshot.png');
    expect(paths).not.toContain('.test-output.txt');
    expect(paths).not.toContain('app/assets/icon.png');
    expect(paths).not.toContain('backend/app.sqlite');
    expect(paths).not.toContain('backend/app.sqlite-wal');
  });

  it('detects multi-terminal domain chips, builds nested compacted trees, smart-collapses deep dirs, and picks primary entry file', () => {
    const entries: WorkspaceFileEntry[] = [
      { path: '.pipeline/01-prd.md', size: 1200, category: 'pipeline' },
      { path: '.pipeline/design-prototype.html', size: 18400, category: 'pipeline' },
      { path: 'app/App.tsx', size: 4900, category: 'source' },
      { path: 'app/src/theme.ts', size: 320, category: 'source' },
      { path: 'app/src/components/Button.tsx', size: 1500, category: 'source' },
      { path: 'app/src/components/Card.tsx', size: 1100, category: 'source' },
      { path: 'app/src/adapters/deep/nested/session.ts', size: 650, category: 'source' },
      { path: 'miniprogram/app.ts', size: 420, category: 'source' },
      { path: 'miniprogram/components/ticker/index.wxml', size: 280, category: 'source' },
      { path: 'miniprogram/components/ticker/index.wxss', size: 310, category: 'source' },
      { path: 'miniprogram/components/badge/index.wxml', size: 190, category: 'source' },
      { path: 'backend/src/server.mjs', size: 3200, category: 'source' },
      { path: 'tests/acceptance.test.mjs', size: 2900, category: 'source' },
      { path: 'package.json', size: 512, category: 'source' },
    ];

    const chips = detectSourceDomainChips(entries);
    expect(chips.map((c) => c.id)).toEqual(['app', 'miniprogram', 'backend', 'tests']);
    expect(chips.find((c) => c.id === 'app')?.label).toBe('App 端');
    expect(chips.find((c) => c.id === 'miniprogram')?.label).toBe('小程序');

    const sourceOnly = entries.filter((e) => e.category === 'source');
    const tree = buildWorkspaceFileTree(sourceOnly, { compactFolders: true });
    expect(tree.map((n) => n.name)).toEqual(['app', 'miniprogram', 'backend', 'tests', 'package.json']);

    const appDir = tree[0]!;
    expect(appDir.kind).toBe('dir');
    if (appDir.kind !== 'dir') return;
    expect(appDir.badge).toBe('App 端');
    expect(appDir.fileCount).toBe(5);
    const srcDir = appDir.children.find((c) => c.kind === 'dir' && c.name === 'src');
    expect(srcDir?.kind).toBe('dir');
    if (srcDir?.kind !== 'dir') return;
    // Single-child empty subfolder chain inside src is compacted
    expect(srcDir.children.some((c) => c.kind === 'dir' && c.name === 'adapters/deep/nested')).toBe(true);

    // Smart collapse collapses depth >= 2 dirs while keeping selected file's ancestors open
    const collapsed = computeSmartCollapsedDirs(tree, 'app/src/components/Button.tsx');
    expect(collapsed.has('app/src/components')).toBe(false);
    expect(collapsed.has('app/src/adapters/deep/nested')).toBe(true);
    expect(collapsed.has('miniprogram/components/ticker')).toBe(true);

    const rows = flattenVisibleFileTree(tree, collapsed, false);
    expect(rows.some((r) => r.kind === 'file' && r.path === 'app/src/components/Button.tsx')).toBe(true);
    expect(rows.some((r) => r.kind === 'file' && r.path === 'app/src/adapters/deep/nested/session.ts')).toBe(false);

    // Preferred initial file selects app/App.tsx over .pipeline/01-prd.md
    expect(pickPreferredInitialWorkspaceFile(entries)).toBe('app/App.tsx');
    expect(formatFileSize(320)).toBe('320B');
    expect(formatFileSize(4915)).toBe('4.8K');
  });
});
