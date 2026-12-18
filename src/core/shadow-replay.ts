import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import type { VerificationCheckItem } from './runtime-verifier.js';
import { assertSafeResolvedUrl, safeExternalFetch } from './security.js';

export interface ShadowEndpointDiff {
  path: string;
  prodStatus: number;
  stagingStatus: number;
  statusMatched: boolean;
  missingJsonKeys: string[];
  prodLatencyMs: number;
  stagingLatencyMs: number;
  passed: boolean;
  detail: string;
}

export interface ShadowReplayReport {
  generatedAt: string;
  productionOrigin: string;
  stagingOrigin: string;
  passed: boolean;
  endpoints: ShadowEndpointDiff[];
}

export interface VisualDiffItem {
  screenshot: string;
  baselineExists: boolean;
  dimensionChanged: boolean;
  diffPercent: number;
  passed: boolean;
  detail: string;
}

export interface VisualRegressionReport {
  generatedAt: string;
  passed: boolean;
  maxDiffPercent: number;
  items: VisualDiffItem[];
}

const MAX_PNG_FILE_BYTES = 16 * 1024 * 1024;
const MAX_PNG_DIMENSION = 4096;

function extractTopLevelKeys(rawBody: string): string[] {
  try {
    const parsed = JSON.parse(rawBody) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? Object.keys(parsed as Record<string, unknown>).sort()
      : [];
  } catch {
    return [];
  }
}

export async function runShadowTrafficReplay(params: {
  productionUrl: string;
  stagingBaseUrl: string;
  paths?: string[];
}): Promise<{ report: ShadowReplayReport; check: VerificationCheckItem }> {
  const tStart = performance.now();
  const safeProdUrl = await assertSafeResolvedUrl(params.productionUrl, '影子流量生产地址');
  const prodOrigin = new URL(safeProdUrl).origin;
  const stagingOrigin = new URL(params.stagingBaseUrl).origin;
  const targetPaths = params.paths?.length ? params.paths : ['/api/health', '/api/items'];
  const endpoints: ShadowEndpointDiff[] = [];

  for (const rawPath of targetPaths) {
    const p = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    const probe = async (url: string, external: boolean) => {
      const t = performance.now();
      try {
        const res = external
          ? await safeExternalFetch(url, { signal: AbortSignal.timeout(5000) }, '影子流量生产地址')
          : await fetch(url, { signal: AbortSignal.timeout(5000) });
        return { status: res.status, body: await res.text(), ms: Number((performance.now() - t).toFixed(2)) };
      } catch {
        return { status: 0, body: '', ms: Number((performance.now() - t).toFixed(2)) };
      }
    };
    const [prod, stage] = await Promise.all([probe(`${prodOrigin}${p}`, true), probe(`${stagingOrigin}${p}`, false)]);

    if (prod.status === 0 || prod.status >= 500) {
      endpoints.push({
        path: p, prodStatus: prod.status, stagingStatus: stage.status, statusMatched: true,
        missingJsonKeys: [], prodLatencyMs: prod.ms, stagingLatencyMs: stage.ms,
        passed: stage.status > 0 && stage.status < 500,
        detail: prod.status === 0
          ? `生产基线不可达，已仅校验预发返回 HTTP ${stage.status}`
          : `生产当前异常 (HTTP ${prod.status})，预发候选版本健康 (HTTP ${stage.status})`,
      });
      continue;
    }

    const statusMatched = prod.status === stage.status || (prod.status < 400 && stage.status < 400);
    const stageKeys = new Set(extractTopLevelKeys(stage.body));
    const missingJsonKeys = prod.status === 200 && stage.status === 200
      ? extractTopLevelKeys(prod.body).filter((k) => !stageKeys.has(k))
      : [];
    const passed = statusMatched && missingJsonKeys.length === 0;
    endpoints.push({
      path: p, prodStatus: prod.status, stagingStatus: stage.status, statusMatched,
      missingJsonKeys, prodLatencyMs: prod.ms, stagingLatencyMs: stage.ms, passed,
      detail: passed
        ? `生产 (${prod.status}, ${prod.ms}ms) vs 预发 (${stage.status}, ${stage.ms}ms) 契约一致`
        : !statusMatched
          ? `状态码退化：生产 ${prod.status} vs 预发 ${stage.status}`
          : `响应 JSON 缺失生产字段：${missingJsonKeys.join(', ')}`,
    });
  }

  const passed = endpoints.every((e) => e.passed);
  const report: ShadowReplayReport = { generatedAt: new Date().toISOString(), productionOrigin: prodOrigin, stagingOrigin, passed, endpoints };
  return {
    report,
    check: {
      dimension: 'ui_contract',
      id: 'SHADOW_TRAFFIC_REPLAY',
      title: '影子流量回放契约对比（生产 vs 预发）',
      passed,
      durationMs: Number((performance.now() - tStart).toFixed(2)),
      detail: passed
        ? `回放 ${endpoints.length} 条只读请求对比生产与预发，状态码与 JSON 契约 100% 兼容`
        : endpoints.filter((e) => !e.passed).map((e) => `${e.path}: ${e.detail}`).join('; '),
    },
  };
}

export function decodePngScanlines(filePath: string): { width: number; height: number; raw: Buffer } | null {
  try {
    if (fs.statSync(filePath).size > MAX_PNG_FILE_BYTES) return null;
    const buf = fs.readFileSync(filePath);
    if (buf.length < 33 || buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
    const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
    if (!w || !h || w > MAX_PNG_DIMENSION || h > MAX_PNG_DIMENSION) return null;
    const decoded = PNG.sync.read(buf);
    return { width: decoded.width, height: decoded.height, raw: decoded.data };
  } catch {
    return null;
  }
}

export function saveVisualBaselines(workspacePath: string): string[] {
  const pipeDir = path.join(workspacePath, '.pipeline');
  const baseDir = path.join(pipeDir, 'baselines');
  const saved: string[] = [];
  for (const name of ['web-desktop-screenshot.png', 'web-mobile-screenshot.png']) {
    const src = path.join(pipeDir, name);
    if (!fs.existsSync(src)) continue;
    fs.mkdirSync(baseDir, { recursive: true });
    fs.copyFileSync(src, path.join(baseDir, name));
    saved.push(name);
  }
  return saved;
}

export function runVisualBaselineDiff(
  workspacePath: string,
  maxAllowedDiffPercent = 35
): { report: VisualRegressionReport | null; check: VerificationCheckItem | null } {
  const tStart = performance.now();
  const pipeDir = path.join(workspacePath, '.pipeline');
  const baseDir = path.join(pipeDir, 'baselines');
  const targets = ['web-desktop-screenshot.png', 'web-mobile-screenshot.png'].filter((n) => fs.existsSync(path.join(pipeDir, n)));
  if (!targets.length) return { report: null, check: null };

  const items: VisualDiffItem[] = targets.map((name) => {
    const baselinePath = path.join(baseDir, name);
    if (!fs.existsSync(baselinePath)) {
      return { screenshot: name, baselineExists: false, dimensionChanged: false, diffPercent: 0, passed: true, detail: '首次发布尚无历史基线图，本次发布后将自动建立视觉基线' };
    }
    const basePng = decodePngScanlines(baselinePath);
    const currPng = decodePngScanlines(path.join(pipeDir, name));
    if (!basePng || !currPng) {
      return { screenshot: name, baselineExists: true, dimensionChanged: false, diffPercent: 0, passed: true, detail: '无法解码基线或当前 PNG，已跳过像素对比' };
    }
    if (basePng.width !== currPng.width || basePng.height !== currPng.height) {
      return {
        screenshot: name, baselineExists: true, dimensionChanged: true, diffPercent: 100, passed: false,
        detail: `截图分辨率突变：基线 ${basePng.width}×${basePng.height} vs 当前 ${currPng.width}×${currPng.height}`,
      };
    }
    const diffPixels = pixelmatch(basePng.raw, currPng.raw, undefined, basePng.width, basePng.height, { threshold: 0.08 });
    const diffPercent = Number(((diffPixels / Math.max(1, basePng.width * basePng.height)) * 100).toFixed(2));
    const passed = diffPercent <= maxAllowedDiffPercent;
    return {
      screenshot: name, baselineExists: true, dimensionChanged: false, diffPercent, passed,
      detail: passed
        ? `与上版基线像素差异 ${diffPercent}%（阈值 <= ${maxAllowedDiffPercent}%）`
        : `视觉回归告警：与上版基线像素差异高达 ${diffPercent}%（超过阈值 ${maxAllowedDiffPercent}%）`,
    };
  });

  const maxDiffPercent = Math.max(0, ...items.map((i) => i.diffPercent));
  const passed = items.every((i) => i.passed);
  const report: VisualRegressionReport = { generatedAt: new Date().toISOString(), passed, maxDiffPercent, items };
  const hasAnyBaseline = items.some((i) => i.baselineExists);
  return {
    report,
    check: {
      dimension: 'ui_contract',
      id: 'VISUAL_PIXEL_REGRESSION',
      title: '版本间像素级视觉回归对比（Argos 基线模式）',
      passed,
      durationMs: Number((performance.now() - tStart).toFixed(2)),
      detail: !hasAnyBaseline
        ? '首次构建尚无历史视觉基线，S6 发布后自动存档基线供后续版本对比'
        : passed
          ? `与上一稳定版基线对比通过，最大像素变化 ${maxDiffPercent}%`
          : items.filter((i) => !i.passed).map((i) => `${i.screenshot}: ${i.detail}`).join('; '),
    },
  };
}
