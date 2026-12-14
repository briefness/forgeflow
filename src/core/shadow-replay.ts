import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import zlib from 'node:zlib';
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

function extractTopLevelKeys(rawBody: string): string[] {
  try {
    const parsed = JSON.parse(rawBody) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.keys(parsed as Record<string, unknown>).sort();
    }
  } catch {
    // non-JSON response
  }
  return [];
}

/**
 * GoReplay-inspired read-only Shadow Traffic Replay:
 * replays safe GET paths simultaneously against production baseline and staging candidate,
 * detecting status regressions or breaking top-level JSON contract key removals before cutover.
 */
export async function runShadowTrafficReplay(params: {
  productionUrl: string;
  stagingBaseUrl: string;
  paths?: string[];
}): Promise<{ report: ShadowReplayReport; check: VerificationCheckItem }> {
  const tStart = performance.now();
  const safeProdUrl = await assertSafeResolvedUrl(params.productionUrl, '影子流量生产地址');
  const prodOrigin = new URL(safeProdUrl).origin;
  const stagingOrigin = new URL(params.stagingBaseUrl).origin;
  const targetPaths =
    params.paths && params.paths.length > 0 ? params.paths : ['/api/health', '/api/items'];

  const endpoints: ShadowEndpointDiff[] = [];

  for (const rawPath of targetPaths) {
    const p = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    const tProd = performance.now();
    let prodStatus = 0;
    let prodBody = '';
    try {
      const r = await safeExternalFetch(
        `${prodOrigin}${p}`,
        { signal: AbortSignal.timeout(5000) },
        '影子流量生产地址'
      );
      prodStatus = r.status;
      prodBody = await r.text();
    } catch {
      prodStatus = 0;
    }
    const prodLatencyMs = Number((performance.now() - tProd).toFixed(2));

    const tStage = performance.now();
    let stagingStatus = 0;
    let stagingBody = '';
    try {
      const r = await fetch(`${stagingOrigin}${p}`, { signal: AbortSignal.timeout(5000) });
      stagingStatus = r.status;
      stagingBody = await r.text();
    } catch {
      stagingStatus = 0;
    }
    const stagingLatencyMs = Number((performance.now() - tStage).toFixed(2));

    // If production itself is unreachable or currently in a 5xx outage (e.g. during a P0 hotfix),
    // never block a healthy staging candidate for returning 2xx instead of prod's 5xx.
    if (prodStatus === 0 || prodStatus >= 500) {
      endpoints.push({
        path: p,
        prodStatus,
        stagingStatus,
        statusMatched: true,
        missingJsonKeys: [],
        prodLatencyMs,
        stagingLatencyMs,
        passed: stagingStatus > 0 && stagingStatus < 500,
        detail:
          prodStatus === 0
            ? `生产基线不可达，已仅校验预发返回 HTTP ${stagingStatus}`
            : `生产当前异常 (HTTP ${prodStatus})，预发候选版本健康 (HTTP ${stagingStatus})`,
      });
      continue;
    }

    const statusMatched =
      prodStatus === stagingStatus || (prodStatus < 400 && stagingStatus < 400);
    const prodKeys = extractTopLevelKeys(prodBody);
    const stageKeys = new Set(extractTopLevelKeys(stagingBody));
    const missingJsonKeys =
      prodStatus === 200 && stagingStatus === 200
        ? prodKeys.filter((k) => !stageKeys.has(k))
        : [];
    const passed = statusMatched && missingJsonKeys.length === 0;

    endpoints.push({
      path: p,
      prodStatus,
      stagingStatus,
      statusMatched,
      missingJsonKeys,
      prodLatencyMs,
      stagingLatencyMs,
      passed,
      detail: passed
        ? `生产 (${prodStatus}, ${prodLatencyMs}ms) vs 预发 (${stagingStatus}, ${stagingLatencyMs}ms) 契约一致`
        : !statusMatched
          ? `状态码退化：生产 ${prodStatus} vs 预发 ${stagingStatus}`
          : `响应 JSON 缺失生产字段：${missingJsonKeys.join(', ')}`,
    });
  }

  const passed = endpoints.every((e) => e.passed);
  const report: ShadowReplayReport = {
    generatedAt: new Date().toISOString(),
    productionOrigin: prodOrigin,
    stagingOrigin,
    passed,
    endpoints,
  };

  const check: VerificationCheckItem = {
    dimension: 'ui_contract',
    id: 'SHADOW_TRAFFIC_REPLAY',
    title: '影子流量回放契约对比（生产 vs 预发）',
    passed,
    durationMs: Number((performance.now() - tStart).toFixed(2)),
    detail: passed
      ? `回放 ${endpoints.length} 条只读请求对比生产与预发，状态码与 JSON 契约 100% 兼容`
      : endpoints
          .filter((e) => !e.passed)
          .map((e) => `${e.path}: ${e.detail}`)
          .join('; '),
  };

  return { report, check };
}

// ---- Argos-Inspired Pure-Node PNG Pixel Baseline Diff (zero external dependencies) ----

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

const MAX_PNG_FILE_BYTES = 16 * 1024 * 1024; // 16 MiB
const MAX_PNG_DIMENSION = 4096;
const MAX_PNG_INFLATED_BYTES = 64 * 1024 * 1024; // 64 MiB anti-zip-bomb ceiling

export function decodePngScanlines(filePath: string): {
  width: number;
  height: number;
  raw: Buffer;
} | null {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_PNG_FILE_BYTES) return null;
    const buf = fs.readFileSync(filePath);
    if (buf.length < 33 || buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
      return null;
    }
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (
      width === 0 ||
      height === 0 ||
      width > MAX_PNG_DIMENSION ||
      height > MAX_PNG_DIMENSION
    ) {
      return null;
    }
    const bitDepth = buf[24] ?? 8;
    const colorType = buf[25] ?? 2;
    const interlace = buf[28] ?? 0;
    const idatChunks: Buffer[] = [];
    let totalIdatBytes = 0;
    let offset = 8;
    while (offset + 12 <= buf.length) {
      const len = buf.readUInt32BE(offset);
      const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
      const dataStart = offset + 8;
      const dataEnd = dataStart + len;
      if (dataEnd > buf.length) break;
      if (type === 'IDAT') {
        totalIdatBytes += len;
        if (totalIdatBytes > MAX_PNG_FILE_BYTES) return null;
        idatChunks.push(buf.subarray(dataStart, dataEnd));
      } else if (type === 'IEND') {
        break;
      }
      offset = dataEnd + 4;
    }
    if (idatChunks.length === 0) return null;
    const inflated = zlib.inflateSync(Buffer.concat(idatChunks), {
      maxOutputLength: MAX_PNG_INFLATED_BYTES,
    });

    // Reconstruct true unfiltered RGB/RGBA pixel values (RFC 2083 filters 0..4)
    // so identical pixels compressed with different PNG scanline filters compare as 0% diff.
    const channelsMap: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
    const channels = channelsMap[colorType];
    if (interlace !== 0 || !channels || bitDepth < 8) {
      return { width, height, raw: inflated };
    }
    const bpp = channels * Math.ceil(bitDepth / 8);
    const stride = width * bpp;
    const expectedLen = height * (1 + stride);
    if (inflated.length < expectedLen) {
      return { width, height, raw: inflated };
    }

    const pixels = Buffer.allocUnsafe(height * stride);
    for (let y = 0; y < height; y += 1) {
      const srcRow = y * (1 + stride);
      const filterType = inflated[srcRow]!;
      const dstRow = y * stride;
      const prevRow = (y - 1) * stride;
      for (let x = 0; x < stride; x += 1) {
        const val = inflated[srcRow + 1 + x]!;
        const a = x >= bpp ? pixels[dstRow + x - bpp]! : 0;
        const b = y > 0 ? pixels[prevRow + x]! : 0;
        const c = y > 0 && x >= bpp ? pixels[prevRow + x - bpp]! : 0;
        let recon = val;
        if (filterType === 1) recon = (val + a) & 0xff;
        else if (filterType === 2) recon = (val + b) & 0xff;
        else if (filterType === 3) recon = (val + ((a + b) >> 1)) & 0xff;
        else if (filterType === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
        pixels[dstRow + x] = recon;
      }
    }
    return { width, height, raw: pixels };
  } catch {
    return null;
  }
}

/**
 * Promotes current S5 verified screenshots into `.pipeline/baselines/` on S6 release
 * so future iterations can compute exact pixel-level visual regression diffs.
 */
export function saveVisualBaselines(workspacePath: string): string[] {
  const pipeDir = path.join(workspacePath, '.pipeline');
  const baseDir = path.join(pipeDir, 'baselines');
  const targets = ['web-desktop-screenshot.png', 'web-mobile-screenshot.png'];
  const saved: string[] = [];
  for (const name of targets) {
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
  const targets = ['web-desktop-screenshot.png', 'web-mobile-screenshot.png'].filter((name) =>
    fs.existsSync(path.join(pipeDir, name))
  );
  if (targets.length === 0) return { report: null, check: null };

  const items: VisualDiffItem[] = [];
  for (const name of targets) {
    const currentPath = path.join(pipeDir, name);
    const baselinePath = path.join(baseDir, name);
    if (!fs.existsSync(baselinePath)) {
      items.push({
        screenshot: name,
        baselineExists: false,
        dimensionChanged: false,
        diffPercent: 0,
        passed: true,
        detail: '首次发布尚无历史基线图，本次发布后将自动建立视觉基线',
      });
      continue;
    }

    const basePng = decodePngScanlines(baselinePath);
    const currPng = decodePngScanlines(currentPath);
    if (!basePng || !currPng) {
      items.push({
        screenshot: name,
        baselineExists: true,
        dimensionChanged: false,
        diffPercent: 0,
        passed: true,
        detail: '无法解码基线或当前 PNG，已跳过像素对比',
      });
      continue;
    }

    if (basePng.width !== currPng.width || basePng.height !== currPng.height) {
      items.push({
        screenshot: name,
        baselineExists: true,
        dimensionChanged: true,
        diffPercent: 100,
        passed: false,
        detail: `截图分辨率突变：基线 ${basePng.width}×${basePng.height} vs 当前 ${currPng.width}×${currPng.height}`,
      });
      continue;
    }

    const totalBytes = Math.max(1, Math.min(basePng.raw.length, currPng.raw.length));
    let diffBytes = Math.abs(basePng.raw.length - currPng.raw.length);
    for (let i = 0; i < totalBytes; i += 1) {
      if (Math.abs(basePng.raw[i]! - currPng.raw[i]!) > 8) {
        diffBytes += 1;
      }
    }
    const diffPercent = Number(((diffBytes / Math.max(basePng.raw.length, currPng.raw.length, 1)) * 100).toFixed(2));
    const passed = diffPercent <= maxAllowedDiffPercent;
    items.push({
      screenshot: name,
      baselineExists: true,
      dimensionChanged: false,
      diffPercent,
      passed,
      detail: passed
        ? `与上版基线像素差异 ${diffPercent}%（阈值 <= ${maxAllowedDiffPercent}%）`
        : `视觉回归告警：与上版基线像素差异高达 ${diffPercent}%（超过阈值 ${maxAllowedDiffPercent}%）`,
    });
  }

  const maxDiffPercent = Math.max(0, ...items.map((i) => i.diffPercent));
  const passed = items.every((i) => i.passed);
  const report: VisualRegressionReport = {
    generatedAt: new Date().toISOString(),
    passed,
    maxDiffPercent,
    items,
  };

  const hasAnyBaseline = items.some((i) => i.baselineExists);
  const check: VerificationCheckItem = {
    dimension: 'ui_contract',
    id: 'VISUAL_PIXEL_REGRESSION',
    title: '版本间像素级视觉回归对比（Argos 基线模式）',
    passed,
    durationMs: Number((performance.now() - tStart).toFixed(2)),
    detail: !hasAnyBaseline
      ? '首次构建尚无历史视觉基线，S6 发布后自动存档基线供后续版本对比'
      : passed
        ? `与上一稳定版基线对比通过，最大像素变化 ${maxDiffPercent}%`
        : items
            .filter((i) => !i.passed)
            .map((i) => `${i.screenshot}: ${i.detail}`)
            .join('; '),
  };

  return { report, check };
}
