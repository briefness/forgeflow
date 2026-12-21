import type { WorkspaceFileEntry } from '../../../src/core/types.js';
import { t } from '../i18n/index.js';

export type ExplorerSection = 'source' | 'docs';
export type SourceDomainId = 'all' | 'app' | 'miniprogram' | 'web' | 'backend' | 'tests';
type ClassifiedDomain = Exclude<SourceDomainId, 'all'> | 'config';

export interface SourceDomainChip {
  id: Exclude<SourceDomainId, 'all'>;
  label: string;
  count: number;
}

export interface FileTreeFileNode {
  kind: 'file';
  path: string;
  name: string;
  size: number;
  ext: string;
  hint: string | null;
}

export interface FileTreeDirNode {
  kind: 'dir';
  path: string;
  name: string;
  badge: string | null;
  fileCount: number;
  children: FileTreeNode[];
}

export type FileTreeNode = FileTreeDirNode | FileTreeFileNode;

export type FlatTreeRow =
  | {
      kind: 'dir';
      key: string;
      path: string;
      name: string;
      depth: number;
      badge: string | null;
      fileCount: number;
      collapsed: boolean;
    }
  | {
      kind: 'file';
      key: string;
      path: string;
      name: string;
      depth: number;
      size: number;
      ext: string;
      hint: string | null;
    };

export const EXT_DOT_CLASS: Record<string, string> = {
  ts: 'bg-blue-500',
  tsx: 'bg-sky-500',
  js: 'bg-amber-400',
  mjs: 'bg-amber-400',
  cjs: 'bg-amber-400',
  jsx: 'bg-amber-400',
  vue: 'bg-emerald-500',
  html: 'bg-emerald-500',
  wxml: 'bg-emerald-500',
  wxss: 'bg-teal-400',
  wxs: 'bg-amber-400',
  css: 'bg-sky-400',
  scss: 'bg-sky-400',
  json: 'bg-orange-400',
  yaml: 'bg-orange-400',
  yml: 'bg-orange-400',
  sql: 'bg-purple-400',
  md: 'bg-zinc-400',
  svg: 'bg-pink-400',
};

const EXT_LANG_LABEL: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TSX',
  js: 'JavaScript',
  mjs: 'ESM JS',
  cjs: 'CommonJS',
  jsx: 'JSX',
  vue: 'Vue',
  html: 'HTML',
  wxml: 'WXML',
  wxss: 'WXSS',
  wxs: 'WXS',
  css: 'CSS',
  scss: 'SCSS',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  sql: 'SQL',
  md: 'Markdown',
  svg: 'SVG',
  txt: 'Text',
};

type BiText = { zh: string; en: string };
const PIPELINE_HINTS: Record<string, BiText> = {
  '.pipeline/01-prd.md': { zh: '产品需求 PRD', en: 'Product PRD' },
  '.pipeline/02-spec.md': { zh: '架构与接口规范', en: 'Architecture & API Spec' },
  '.pipeline/03-tasks.json': { zh: '开发切片任务', en: 'Task Slices' },
  '.pipeline/04-verify.md': { zh: '预发验收报告', en: 'Verification Report' },
  '.pipeline/05-production.md': { zh: '生产发布清单', en: 'Release Checklist' },
  '.pipeline/design-prototype.html': { zh: '交互设计原型', en: 'Interactive Prototype' },
  '.pipeline/design-figma.svg': { zh: 'Figma 矢量稿', en: 'Figma Vector SVG' },
  '.pipeline/design-tokens.css': { zh: '设计 Token 变量', en: 'CSS Design Tokens' },
  '.pipeline/design-tokens.figma.json': { zh: 'Figma Tokens', en: 'Figma Tokens' },
  '.pipeline/design-spec.json': { zh: '设计规范元数据', en: 'Design Spec Metadata' },
  '.pipeline/DESIGN.md': { zh: '设计系统说明', en: 'Design System Doc' },
  '.pipeline/schema.sql': { zh: '数据库 Schema', en: 'Database Schema' },
  '.pipeline/stack.json': { zh: '技术栈配置', en: 'Stack Config' },
  '.pipeline/quality-report.json': { zh: '代码质量评分', en: 'Quality Scorecard' },
  '.pipeline/verification-report.json': { zh: '运行时验收报告', en: 'Runtime Verification' },
  '.pipeline/code-review.json': { zh: '代码审查报告', en: 'Code Review Report' },
  '.pipeline/staging-release.json': { zh: '预发构建清单', en: 'Staging Manifest' },
  '.pipeline/acceptance-scenarios.json': { zh: '验收测试剧本', en: 'Acceptance Scenarios' },
  '.pipeline/acceptance-scenarios-miniprogram.json': { zh: '小程序验收剧本', en: 'Mini-App Scenarios' },
  '.pipeline/changelog-requests.md': { zh: '变更需求记录', en: 'Change Requests' },
  '.pipeline/human-feedback.md': { zh: '人工审阅意见', en: 'Human Review Notes' },
  '.pipeline/lessons-learned.md': { zh: '项目避坑经验', en: 'Lessons Learned' },
  'DESIGN.md': { zh: '设计系统说明', en: 'Design System' },
  'AGENTS.md': { zh: 'AI 工程守则', en: 'Engineering Charter' },
  'README.md': { zh: '项目说明文档', en: 'README' },
};

const TOP_DIR_BADGES: Record<string, BiText> = {
  app: { zh: 'App 端', en: 'App' },
  miniprogram: { zh: '小程序', en: 'Mini-App' },
  'custom-tab-bar': { zh: '小程序', en: 'Mini-App' },
  public: { zh: 'Web', en: 'Web' },
  web: { zh: 'Web', en: 'Web' },
  client: { zh: 'Web', en: 'Web' },
  frontend: { zh: 'Web', en: 'Web' },
  backend: { zh: '后端', en: 'Backend' },
  server: { zh: '后端', en: 'Backend' },
  migrations: { zh: '数据库', en: 'DB' },
  tests: { zh: '测试', en: 'Tests' },
  __tests__: { zh: '测试', en: 'Tests' },
  e2e: { zh: 'E2E', en: 'E2E' },
  '.maestro': { zh: 'Maestro', en: 'Maestro' },
  '.pipeline': { zh: '阶段产物', en: 'Artifacts' },
  docs: { zh: '文档', en: 'Docs' },
};

const TOP_DIR_ORDER = [
  'app', 'ios', 'android', 'miniprogram', 'custom-tab-bar',
  'web', 'client', 'frontend', 'public', 'src',
  'backend', 'server', 'migrations', 'prisma',
  'scripts', 'tests', '__tests__', 'e2e', '.maestro',
  'docs', '.pipeline',
];
const TOP_DIR_RANK = new Map(TOP_DIR_ORDER.map((d, i) => [d, i]));

const DOMAIN_META: Array<{ id: Exclude<SourceDomainId, 'all'>; zh: string; en: string }> = [
  { id: 'app', zh: 'App 端', en: 'App' },
  { id: 'miniprogram', zh: '小程序', en: 'Mini-App' },
  { id: 'web', zh: 'Web', en: 'Web' },
  { id: 'backend', zh: '后端', en: 'Backend' },
  { id: 'tests', zh: '测试', en: 'Tests' },
];

const PREFERRED_ENTRY_PATHS = [
  'app/App.tsx',
  'public/index.html',
  'web/src/App.vue',
  'src/App.vue',
  'src/App.tsx',
  'miniprogram/app.ts',
  'miniprogram/pages/markets/index.wxml',
  'miniprogram/pages/index/index.wxml',
  'backend/src/server.mjs',
  'src/server.mjs',
  'README.md',
  '.pipeline/design-prototype.html',
  '.pipeline/01-prd.md',
];

const normalizePath = (p: string): string => p.replace(/\\/g, '/').replace(/^\.\//, '');

const getFileExt = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
};

export function isDocsOrPipelineFile(rawPath: string): boolean {
  const p = normalizePath(rawPath);
  return p.startsWith('.pipeline/') || p.startsWith('docs/') || p === 'DESIGN.md' || p === 'AGENTS.md';
}

export function classifySourceDomain(rawPath: string, opts?: { hasMiniProgramRoot?: boolean }): ClassifiedDomain {
  const p = normalizePath(rawPath);
  const lower = p.toLowerCase();
  const base = p.split('/').pop() ?? p;
  const ext = getFileExt(base);

  if (
    p.startsWith('miniprogram/') ||
    p.startsWith('custom-tab-bar/') ||
    base === 'project.config.json' ||
    base === 'project.private.config.json' ||
    ext === 'wxml' ||
    ext === 'wxss' ||
    ext === 'wxs' ||
    (opts?.hasMiniProgramRoot && p.startsWith('pages/'))
  ) {
    return 'miniprogram';
  }
  if (p.startsWith('app/') || p.startsWith('ios/') || p.startsWith('android/') || p.startsWith('.maestro/') || base === 'eas.json') {
    return 'app';
  }
  if (
    p.startsWith('tests/') ||
    p.startsWith('__tests__/') ||
    p.startsWith('e2e/') ||
    p.startsWith('scripts/') ||
    /\.(?:test|spec)\.[a-z0-9]+$/i.test(base)
  ) {
    return 'tests';
  }
  if (
    p.startsWith('public/') ||
    p.startsWith('web/') ||
    p.startsWith('client/') ||
    p.startsWith('frontend/') ||
    lower === 'index.html' ||
    (p.startsWith('src/') && ['vue', 'jsx', 'tsx', 'css', 'scss', 'html'].includes(ext))
  ) {
    return 'web';
  }
  if (
    p.startsWith('backend/') ||
    p.startsWith('server/') ||
    p.startsWith('migrations/') ||
    p.startsWith('prisma/') ||
    ext === 'sql' ||
    (p.startsWith('src/') && ['mjs', 'cjs', 'js', 'ts'].includes(ext))
  ) {
    return 'backend';
  }
  return 'config';
}

function hasMiniProgramIndicators(files: WorkspaceFileEntry[]): boolean {
  return files.some((f) => {
    const p = normalizePath(f.path);
    return p === 'project.config.json' || p === 'app.json' || /\.(?:wxml|wxss|wxs)$/i.test(p);
  });
}

export function detectSourceDomainChips(files: WorkspaceFileEntry[]): SourceDomainChip[] {
  const sourceFiles = files.filter((f) => !isDocsOrPipelineFile(f.path));
  const hasMp = hasMiniProgramIndicators(sourceFiles);
  const counts = new Map<Exclude<SourceDomainId, 'all'>, number>();
  for (const f of sourceFiles) {
    const domain = classifySourceDomain(f.path, { hasMiniProgramRoot: hasMp });
    if (domain !== 'config') counts.set(domain, (counts.get(domain) ?? 0) + 1);
  }
  const active = DOMAIN_META
    .map((m) => ({ id: m.id, label: t(m.zh, m.en), count: counts.get(m.id) ?? 0 }))
    .filter((c) => c.count > 0);
  return active.length >= 2 ? active : [];
}

export function friendlyFileHint(rawPath: string): string | null {
  const hit = PIPELINE_HINTS[normalizePath(rawPath)];
  return hit ? t(hit.zh, hit.en) : null;
}

export function topLevelDirBadge(dirName: string): string | null {
  const hit = TOP_DIR_BADGES[dirName];
  return hit ? t(hit.zh, hit.en) : null;
}

export function describeFileLanguage(ext: string, _name?: string): { label: string; dotClass: string } {
  const low = ext.toLowerCase();
  return {
    label: EXT_LANG_LABEL[low] ?? (low ? low.toUpperCase() : 'TEXT'),
    dotClass: EXT_DOT_CLASS[low] ?? 'bg-zinc-500/60',
  };
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${Math.max(0, Math.round(bytes))}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

interface MutableDir {
  name: string;
  path: string;
  dirs: Map<string, MutableDir>;
  files: FileTreeFileNode[];
}

function finalizeDir(dir: MutableDir, depth: number, compactFolders: boolean): FileTreeDirNode {
  let name = dir.name;
  let fullPath = dir.path;
  let cur = dir;

  if (compactFolders && depth >= 1) {
    while (cur.files.length === 0 && cur.dirs.size === 1) {
      const onlyChild = [...cur.dirs.values()][0]!;
      name = `${name}/${onlyChild.name}`;
      fullPath = onlyChild.path;
      cur = onlyChild;
    }
  }

  const childDirs = [...cur.dirs.values()]
    .map((d) => finalizeDir(d, depth + 1, compactFolders))
    .sort((a, b) => {
      if (depth === -1) {
        const ra = TOP_DIR_RANK.get(a.name.split('/')[0]!) ?? 50;
        const rb = TOP_DIR_RANK.get(b.name.split('/')[0]!) ?? 50;
        if (ra !== rb) return ra - rb;
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });

  const childFiles = [...cur.files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const fileCount = childFiles.length + childDirs.reduce((sum, d) => sum + d.fileCount, 0);

  return {
    kind: 'dir',
    path: fullPath,
    name,
    badge: depth === 0 ? topLevelDirBadge(name.split('/')[0]!) : null,
    fileCount,
    children: [...childDirs, ...childFiles],
  };
}

export function buildWorkspaceFileTree(
  files: WorkspaceFileEntry[],
  opts?: { compactFolders?: boolean }
): FileTreeNode[] {
  const root: MutableDir = { name: '', path: '', dirs: new Map(), files: [] };
  for (const f of files) {
    const clean = normalizePath(f.path);
    const parts = clean.split('/').filter(Boolean);
    if (!parts.length) continue;
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      const nextPath = cur.path ? `${cur.path}/${seg}` : seg;
      let nextDir = cur.dirs.get(seg);
      if (!nextDir) {
        nextDir = { name: seg, path: nextPath, dirs: new Map(), files: [] };
        cur.dirs.set(seg, nextDir);
      }
      cur = nextDir;
    }
    const name = parts[parts.length - 1]!;
    cur.files.push({
      kind: 'file',
      path: clean,
      name,
      size: f.size,
      ext: getFileExt(name),
      hint: friendlyFileHint(clean),
    });
  }
  const finalized = finalizeDir(root, -1, opts?.compactFolders ?? true);
  return finalized.children;
}

export function collectAllDirPaths(nodes: FileTreeNode[]): string[] {
  const out: string[] = [];
  const walk = (list: FileTreeNode[]) => {
    for (const n of list) {
      if (n.kind === 'dir') {
        out.push(n.path);
        walk(n.children);
      }
    }
  };
  walk(nodes);
  return out;
}

export function getAncestorDirPaths(nodes: FileTreeNode[], targetFilePath: string | null): Set<string> {
  const result = new Set<string>();
  if (!targetFilePath) return result;
  const target = normalizePath(targetFilePath);
  const dfs = (list: FileTreeNode[]): boolean => {
    for (const n of list) {
      if (n.kind === 'file' && n.path === target) return true;
      if (n.kind === 'dir' && dfs(n.children)) {
        result.add(n.path);
        return true;
      }
    }
    return false;
  };
  dfs(nodes);
  return result;
}

export function computeSmartCollapsedDirs(
  nodes: FileTreeNode[],
  selectedFilePath: string | null
): Set<string> {
  const collapsed = new Set<string>();
  const keepOpen = getAncestorDirPaths(nodes, selectedFilePath);
  const walk = (list: FileTreeNode[], depth: number) => {
    for (const n of list) {
      if (n.kind !== 'dir') continue;
      const directFileCount = n.children.filter((c) => c.kind === 'file').length;
      const shouldCollapse = depth >= 2 || (depth >= 1 && directFileCount > 12);
      if (shouldCollapse && !keepOpen.has(n.path)) collapsed.add(n.path);
      walk(n.children, depth + 1);
    }
  };
  walk(nodes, 0);
  return collapsed;
}

export function flattenVisibleFileTree(
  nodes: FileTreeNode[],
  collapsedDirs: Set<string>,
  expandAll = false
): FlatTreeRow[] {
  const rows: FlatTreeRow[] = [];
  const walk = (list: FileTreeNode[], depth: number) => {
    for (const n of list) {
      if (n.kind === 'dir') {
        const collapsed = !expandAll && collapsedDirs.has(n.path);
        rows.push({
          kind: 'dir',
          key: `d:${n.path}`,
          path: n.path,
          name: n.name,
          depth,
          badge: n.badge,
          fileCount: n.fileCount,
          collapsed,
        });
        if (!collapsed) walk(n.children, depth + 1);
      } else {
        rows.push({
          kind: 'file',
          key: `f:${n.path}`,
          path: n.path,
          name: n.name,
          depth,
          size: n.size,
          ext: n.ext,
          hint: n.hint,
        });
      }
    }
  };
  walk(nodes, 0);
  return rows;
}

export function pickPreferredInitialWorkspaceFile(files: WorkspaceFileEntry[]): string | null {
  if (!files.length) return null;
  const byPath = new Map(files.map((f) => [normalizePath(f.path), normalizePath(f.path)]));
  for (const cand of PREFERRED_ENTRY_PATHS) {
    if (byPath.has(cand)) return cand;
  }
  const firstSource = files.find((f) => !isDocsOrPipelineFile(f.path));
  return normalizePath((firstSource ?? files[0]!).path);
}
