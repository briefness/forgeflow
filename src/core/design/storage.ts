import fs from 'node:fs';
import path from 'node:path';
import {
  DESIGN_FIGMA_SVG_REL,
  DESIGN_PROTOTYPE_REL,
  DESIGN_REFS_DIR_REL,
  DESIGN_SPEC_REL,
  DESIGN_TOKENS_CSS_REL,
  MAX_DESIGN_IMAGE_BYTES,
  PIPELINE_DESIGN_MD_REL,
  ROOT_DESIGN_MD_REL,
  isAllowedDesignRefFilename,
  type AntiSlopFinding,
  type DesignReferenceAsset,
  type DesignSpec,
  type ExistingStyleProfile,
} from './catalog.js';
import { ANTI_SLOP_RULES } from './static-integrity.js';

export const readFileIfExists = (abs: string): string | null => (fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null);

export function detectImageMimeFromBuffer(buf: Buffer): { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: 'png' | 'jpg' | 'webp' } | null {
  if (buf.length < 12) return null;
  if (buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return { mimeType: 'image/png', ext: 'png' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mimeType: 'image/jpeg', ext: 'jpg' };
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { mimeType: 'image/webp', ext: 'webp' };
  return null;
}

export function loadDesignSpec(workspacePath: string): DesignSpec | null {
  try {
    const raw = readFileIfExists(path.join(workspacePath, DESIGN_SPEC_REL));
    return raw ? (JSON.parse(raw) as DesignSpec) : null;
  } catch { return null; }
}

export function hasDesignPrototype(workspacePath: string): boolean {
  const abs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
  try { return fs.existsSync(abs) && fs.statSync(abs).size > 0; } catch { return false; }
}

export const readDesignPrototypeHtml = (ws: string): string | null => readFileIfExists(path.join(ws, DESIGN_PROTOTYPE_REL));
export const readDesignTokensCss = (ws: string): string | null => readFileIfExists(path.join(ws, DESIGN_TOKENS_CSS_REL));
export const readDesignFigmaSvgRaw = (ws: string): string | null => readFileIfExists(path.join(ws, DESIGN_FIGMA_SVG_REL));
export const readDesignMarkdown = (ws: string): string | null =>
  readFileIfExists(path.join(ws, PIPELINE_DESIGN_MD_REL)) ?? readFileIfExists(path.join(ws, ROOT_DESIGN_MD_REL));

export function listDesignReferences(workspacePath: string): DesignReferenceAsset[] {
  const labelMap = new Map((loadDesignSpec(workspacePath)?.references ?? []).map((r) => [r.filename, r]));
  const refsDir = path.join(workspacePath, DESIGN_REFS_DIR_REL);
  if (!fs.existsSync(refsDir)) return [];
  const results: DesignReferenceAsset[] = [];
  for (const entry of fs.readdirSync(refsDir).sort()) {
    if (!isAllowedDesignRefFilename(entry)) continue;
    const abs = path.join(refsDir, entry);
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_DESIGN_IMAGE_BYTES) continue;
      const detected = detectImageMimeFromBuffer(fs.readFileSync(abs));
      if (!detected) continue;
      const meta = labelMap.get(entry);
      results.push({
        filename: entry,
        label: meta?.label || entry.replace(/\.[a-z]+$/i, ''),
        mimeType: detected.mimeType,
        bytes: stat.size,
        uploadedAt: meta?.uploadedAt || stat.mtime.toISOString(),
      });
    } catch { /* ignore unreadable */ }
  }
  return results;
}

export function readDesignReferenceBuffer(workspacePath: string, filename: string): { buffer: Buffer; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' } | null {
  if (!isAllowedDesignRefFilename(filename)) throw new Error('非法设计稿文件名');
  const abs = path.join(workspacePath, DESIGN_REFS_DIR_REL, filename);
  if (!fs.existsSync(abs)) return null;
  const buf = fs.readFileSync(abs);
  const detected = detectImageMimeFromBuffer(buf);
  if (!detected) throw new Error('设计稿图片格式损坏或不受支持');
  return { buffer: buf, mimeType: detected.mimeType };
}

export function scanExistingProjectStyle(workspacePath: string): ExistingStyleProfile {
  const uiLibraries: string[] = [];
  const cssFrameworks: string[] = [];
  const styleFiles: string[] = [];
  const cssVariables = new Set<string>();
  const rootDesignMd = readFileIfExists(path.join(workspacePath, ROOT_DESIGN_MD_REL))?.trim() || null;

  try {
    const pkgRaw = readFileIfExists(path.join(workspacePath, 'package.json'));
    if (pkgRaw) {
      const pkg = JSON.parse(pkgRaw) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      for (const [k, label] of [
        ['antd', 'Ant Design'], ['@mui/material', 'Material UI'], ['@chakra-ui/react', 'Chakra UI'],
        ['@radix-ui/react-dialog', 'Radix UI / shadcn'], ['element-plus', 'Element Plus'], ['naive-ui', 'Naive UI'],
        ['ant-design-vue', 'Ant Design Vue'], ['vuetify', 'Vuetify'], ['primevue', 'PrimeVue'],
        ['@headlessui/vue', 'Headless UI'], ['@headlessui/react', 'Headless UI'], ['lucide-vue-next', 'Lucide Icons'],
        ['lucide-react', 'Lucide Icons'], ['nativewind', 'NativeWind'], ['react-native-paper', 'React Native Paper'],
      ] as const) {
        if (deps[k] && !uiLibraries.includes(label)) uiLibraries.push(label);
      }
      if (deps.tailwindcss || deps['@tailwindcss/vite'] || deps['@tailwindcss/postcss']) cssFrameworks.push('Tailwind CSS');
      if (deps.sass || deps['node-sass']) cssFrameworks.push('Sass/SCSS');
      if (deps.less) cssFrameworks.push('Less');
      if (deps['styled-components'] || deps['@emotion/react']) cssFrameworks.push('CSS-in-JS');
    }
  } catch { /* ignore */ }

  for (const cfg of ['tailwind.config.js', 'tailwind.config.ts', 'tailwind.config.mjs', 'tailwind.config.cjs']) {
    if (fs.existsSync(path.join(workspacePath, cfg))) {
      styleFiles.push(cfg);
      if (!cssFrameworks.includes('Tailwind CSS')) cssFrameworks.push('Tailwind CSS');
    }
  }

  const ignored = new Set(['node_modules', '.git', 'dist', 'build', '.pipeline']);
  const walk = (dir: string, depth: number) => {
    if (depth > 3 || styleFiles.length >= 16 || !fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (ignored.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs, depth + 1);
      else if (/\.(?:css|scss|less)$/i.test(e.name)) {
        styleFiles.push(path.relative(workspacePath, abs));
        try {
          for (const m of fs.readFileSync(abs, 'utf8').slice(0, 12_000).matchAll(/(--[a-zA-Z0-9_-]{2,40})\s*:\s*([^;\n]{1,48})/g)) {
            if (cssVariables.size < 16) cssVariables.add(`${m[1]}: ${m[2]!.trim()}`);
          }
        } catch { /* ignore */ }
      }
    }
  };
  for (const d of ['src', 'web/src', 'app', 'styles', 'client/src', 'frontend/src']) walk(path.join(workspacePath, d), 0);

  const parts = [
    ...(rootDesignMd ? ['已检测到仓库既有 DESIGN.md 规范'] : []),
    ...(cssFrameworks.length ? [`样式方案：${cssFrameworks.join(' / ')}`] : []),
    ...(uiLibraries.length ? [`已有组件库：${uiLibraries.join(' / ')}`] : []),
    ...(styleFiles.length ? [`样式文件：${styleFiles.slice(0, 4).join(', ')}`] : []),
    ...(cssVariables.size ? [`已提取 ${cssVariables.size} 个主题 CSS 变量`] : []),
  ];
  return {
    uiLibraries, cssFrameworks, styleFiles: styleFiles.slice(0, 12), cssVariablesSample: [...cssVariables],
    hasExistingDesignMd: Boolean(rootDesignMd), existingDesignMdSnippet: rootDesignMd ? rootDesignMd.slice(0, 1200) : null,
    summary: parts.length
      ? `存量项目保持现有视觉风格（${parts.join('；')}），严禁推翻既有设计系统或引入冲突的新 UI 库。`
      : '存量项目保持现有视觉与布局风格，不生成新设计稿，新增页面/组件需与现有页面保持一致。',
  };
}

export const READONLY_PLATFORM_KIT_FILES = new Set([
  'public/motion-kit.js',
  'public/motion-kit.css',
  'public/ui-kit.js',
  'public/ui-kit.css',
  'public/webgl-stage.js',
  'public/globe-3d.js',
]);

const PLATFORM_GENERATED_DESIGN_FILES = new Set([
  'app/src/design/tokens.ts',
  'app/src/design/PrototypeIcons.tsx',
  'styles/design-tokens.wxss',
  'utils/design-tokens.js',
  'public/prototype-runtime.js',
  'public/prototype-module.js',
]);

/** Identifies read-only platform kits, deterministically compiled design modules, or inactive Web snapshots on pure mobile repos. */
export function isPlatformGeneratedDesignFile(relPath: string, workspacePath?: string): boolean {
  const rel = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (READONLY_PLATFORM_KIT_FILES.has(rel) || PLATFORM_GENERATED_DESIGN_FILES.has(rel)) return true;
  if (workspacePath && rel.startsWith('public/')) {
    const isPureMobile = fs.existsSync(path.join(workspacePath, 'app/App.tsx'))
      || fs.existsSync(path.join(workspacePath, 'app/App.jsx'))
      || fs.existsSync(path.join(workspacePath, 'project.config.json'));
    if (isPureMobile) return true;
  }
  return false;
}

const FRONTEND_EXTS = new Set(['.vue', '.tsx', '.jsx', '.html', '.css', '.scss']);
const AUDIT_IGNORED = new Set(['.git', 'node_modules', 'dist', 'build', 'data', '.pipeline']);

function stripInteractiveCssBlocks(css: string): string {
  // Ignore on-demand interaction rules (:hover/:focus/:active) so only always-on resting will-change layers are counted.
  return css.replace(/([^{}]+)\{[^{}]*\}/g, (block, selector: string) =>
    /:(?:hover|focus(?:-visible|-within)?|active)\b/i.test(selector) ? '' : block
  );
}

export function runAntiSlopAudit(workspacePath: string, options?: { onlyFiles?: string[] }): AntiSlopFinding[] {
  if (!fs.existsSync(workspacePath)) return [];
  const files: string[] = [];
  if (options?.onlyFiles) {
    for (const rel of options.onlyFiles) {
      const abs = path.join(workspacePath, rel);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile() && FRONTEND_EXTS.has(path.extname(abs).toLowerCase())) files.push(abs);
    }
  } else {
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (AUDIT_IGNORED.has(e.name)) continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) walk(abs);
        else if (e.isFile() && FRONTEND_EXTS.has(path.extname(e.name).toLowerCase())) files.push(abs);
      }
    };
    walk(workspacePath);
  }

  const findings: AntiSlopFinding[] = [];
  for (const abs of files) {
    const rel = path.relative(workspacePath, abs).replace(/\\/g, '/');
    if (isPlatformGeneratedDesignFile(rel, workspacePath)) continue;
    let content: string;
    try { content = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    for (const r of ANTI_SLOP_RULES) if (r.regex.test(content)) findings.push({ file: rel, rule: r.rule, detail: r.detail });
    const ext = path.extname(abs).toLowerCase();
    if (ext !== '.css' && ext !== '.scss') {
      const beams = content.match(/\bdata-ff-beam\b/g)?.length ?? 0;
      const marquees = content.match(/\bdata-ff-marquee\b/g)?.length ?? 0;
      if (beams > 3 || marquees > 2) {
        findings.push({ file: rel, rule: 'SLOP_EXCESSIVE_MOTION_OVERLOAD', detail: `检测到“圣诞树式”动效堆砌（data-ff-beam=${beams} 处 / data-ff-marquee=${marquees} 处）；单页流光边框 <= 2 处、跑马灯 <= 1 处` });
      }
    }
    const wcSource = (ext === '.css' || ext === '.scss') ? stripInteractiveCssBlocks(content) : content;
    const wc = wcSource.match(/\bwill-change\s*:\s*(?!auto\b)/gi)?.length ?? 0;
    if (wc > 6) findings.push({ file: rel, rule: 'PERF_WILL_CHANGE_OVERALLOCATION', detail: `单文件存在 ${wc} 处常驻 will-change 图层提升声明（>6 处），易耗尽 GPU 显存，请仅在交互态按需提升` });
  }
  return findings;
}
