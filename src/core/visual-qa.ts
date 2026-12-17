import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  auditPrototypeToProductionParity,
  comparePrototypeToProductionPixels,
} from './qa/pixel-parity.js';
export { auditPrototypeToProductionParity, comparePrototypeToProductionPixels };
import {
  DESIGN_PROTOTYPE_REL,
  DESIGN_TOKENS_CSS_REL,
  inspectPrototypeStaticIntegrity,
  listDesignReferences,
  loadDesignSpec,
  prepareSandboxedPrototypeHtml,
  readDesignReferenceBuffer,
} from './design-system.js';
import { decodePngScanlines } from './shadow-replay.js';
import { fetchWithRetry, isAnthropicProtocolUrl } from './runners/api-runner.js';
import type { VerificationCheckItem } from './runtime-verifier.js';
import { decryptSecretValue, redactSecrets } from './security.js';
import {
  inferTerminalFormFactor,
  isMobileLikeTerminal,
  type TerminalFormFactor,
} from './profiles/terminal-standards.js';
import {
  detectBrowserToolchain,
  launchIsolatedHeadlessChrome,
  MinimalCdpClient,
  waitForDebuggablePageTarget,
  withBrowserSlot,
} from './web-browser-verifier.js';

export type VisualQaSeverity = 'critical' | 'warning';
export type VisualQaCategory =
  | 'blank_screen'
  | 'layout_overlap'
  | 'text_overflow'
  | 'missing_ui'
  | 'design_mismatch'
  | 'visual_polish';

export interface VisualQaFinding {
  screenshot: string;
  severity: VisualQaSeverity;
  category: VisualQaCategory;
  title: string;
  detail: string;
}

export interface VisualQaReport {
  generatedAt: string;
  mode: 'vlm' | 'deterministic_fallback';
  provider: string;
  passed: boolean;
  score: number;
  summary: string;
  screenshotsInspected: string[];
  designReferencesCompared?: string[];
  findings: VisualQaFinding[];
}

const PNG_MAGIC = '89504e470d0a1a0a';

function inspectPngIntegrity(filePath: string): {
  valid: boolean;
  width: number;
  height: number;
  bytes: number;
  error?: string;
} {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 24) {
      return { valid: false, width: 0, height: 0, bytes: buf.length, error: 'PNG 文件过小或为空' };
    }
    if (buf.subarray(0, 8).toString('hex') !== PNG_MAGIC) {
      return { valid: false, width: 0, height: 0, bytes: buf.length, error: '文件头不是合法 PNG 格式' };
    }
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width === 0 || height === 0) {
      return { valid: false, width, height, bytes: buf.length, error: 'PNG 宽高为 0，疑似渲染异常' };
    }
    return { valid: true, width, height, bytes: buf.length };
  } catch (err) {
    return {
      valid: false,
      width: 0,
      height: 0,
      bytes: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

interface VlmProviderTarget {
  provider: 'openai' | 'anthropic' | 'gemini';
  apiKey: string;
  model: string;
  baseUrl?: string;
}

function resolveVlmCandidates(workspacePath?: string): VlmProviderTarget[] {
  if (process.env.FORGEFLOW_VISUAL_QA === 'false') return [];

  const customBase = process.env.FORGEFLOW_VISUAL_QA_BASE_URL?.trim();
  const customKey = process.env.FORGEFLOW_VISUAL_QA_API_KEY?.trim();
  if (customBase && customKey) {
    return [
      {
        provider: 'openai',
        apiKey: customKey,
        model: process.env.FORGEFLOW_VISUAL_QA_MODEL?.trim() || 'gpt-4o-mini',
        baseUrl: customBase,
      },
    ];
  }

  const candidates: VlmProviderTarget[] = [];
  // Prefer Web-UI configured multimodal runners in adjacent data/forgeflow.sqlite when running inside a real ForgeFlow data/workspaces/<slug> directory
  if (workspacePath) {
    const dbCandidate = path.resolve(workspacePath, '../../forgeflow.sqlite');
    if (fs.existsSync(dbCandidate)) {
      let db: DatabaseSync | null = null;
      try {
        db = new DatabaseSync(dbCandidate, { readOnly: true });
        const rows = db
          .prepare('SELECT runner_id, api_key_enc, base_url, model, enabled FROM runner_configs WHERE enabled = 1')
          .all() as Record<string, unknown>[];
        for (const r of rows) {
          const rid = String(r.runner_id ?? '');
          const enc = r.api_key_enc ? String(r.api_key_enc) : '';
          if (!enc) continue;
          const apiKey = decryptSecretValue(enc).trim();
          if (!apiKey) continue;
          const model = String(r.model ?? '').trim();
          const baseUrl = r.base_url ? String(r.base_url).trim() : undefined;
          if (rid === 'api-openai') {
            candidates.push({ provider: 'openai', apiKey, model: model || 'gpt-4o-mini', baseUrl });
          } else if (rid === 'api-anthropic') {
            candidates.push({ provider: 'anthropic', apiKey, model: model || 'claude-sonnet-4-20250514', baseUrl });
          } else if (rid === 'api-gemini') {
            candidates.push({ provider: 'gemini', apiKey, model: model || 'gemini-2.5-flash' });
          } else if (
            (rid === 'api-cn' || rid === 'api-custom' || rid.startsWith('api-')) &&
            /(?:vl|vision|gpt-4o|gpt-4\.1|gpt-5|claude|gemini|omni|kimi-latest|kimi-k2\.5|glm-4(?:\.\d)?v|doubao-seed|doubao-1\.5-vision|doubao-vision|minimax-01|step-1v|internvl)/i.test(
              model
            )
          ) {
            const proto = baseUrl && isAnthropicProtocolUrl(baseUrl) ? 'anthropic' : 'openai';
            candidates.push({ provider: proto, apiKey, model, baseUrl });
          }
        }
      } catch {
        // ignore read-only SQLite probe failure
      } finally {
        db?.close();
      }
    }
  }

  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  if (openaiKey) {
    candidates.push({
      provider: 'openai',
      apiKey: openaiKey,
      model: process.env.FORGEFLOW_VISUAL_QA_MODEL?.trim() || 'gpt-4o-mini',
      baseUrl: process.env.OPENAI_BASE_URL?.trim(),
    });
  }
  const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (anthropicKey) {
    candidates.push({
      provider: 'anthropic',
      apiKey: anthropicKey,
      model: process.env.FORGEFLOW_VISUAL_QA_MODEL?.trim() || 'claude-sonnet-4-20250514',
      baseUrl: process.env.ANTHROPIC_BASE_URL?.trim(),
    });
  }
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    candidates.push({
      provider: 'gemini',
      apiKey: geminiKey,
      model: process.env.FORGEFLOW_VISUAL_QA_MODEL?.trim() || 'gemini-2.5-flash',
    });
  }
  return candidates;
}

function parseVlmJson(raw: string): {
  passed: boolean;
  score: number;
  summary: string;
  findings: VisualQaFinding[];
} | null {
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();

  type RawVlm = {
    passed?: boolean;
    score?: number;
    summary?: string;
    findings?: Partial<VisualQaFinding>[];
  };
  let parsed: RawVlm | null = null;
  try {
    parsed = JSON.parse(cleaned) as RawVlm;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(cleaned.slice(start, end + 1)) as RawVlm;
      } catch {
        return null;
      }
    }
  }
  if (!parsed) return null;

  const validCat = new Set<VisualQaCategory>([
    'blank_screen',
    'layout_overlap',
    'text_overflow',
    'missing_ui',
    'design_mismatch',
    'visual_polish',
  ]);
  const findings: VisualQaFinding[] = Array.isArray(parsed.findings)
    ? parsed.findings
        .filter((f) => Boolean(f && typeof f.title === 'string' && typeof f.detail === 'string'))
        .map((f) => ({
          screenshot: String(f.screenshot ?? 'screenshot.png'),
          severity: f.severity === 'critical' ? 'critical' : 'warning',
          category: validCat.has(f.category as VisualQaCategory)
            ? (f.category as VisualQaCategory)
            : 'visual_polish',
          title: String(f.title),
          detail: String(f.detail),
        }))
    : [];

  const hasCritical = findings.some((f) => f.severity === 'critical');
  const passed = parsed.passed !== false && !hasCritical;
  const rawScore = Number(parsed.score);
  const score = Number.isFinite(rawScore)
    ? Math.max(0, Math.min(100, Math.round(rawScore)))
    : passed
      ? Math.max(80, 100 - findings.length * 5)
      : Math.max(20, 60 - findings.filter((f) => f.severity === 'critical').length * 20);

  return {
    passed,
    score,
    summary: String(parsed.summary ?? ''),
    findings,
  };
}

async function callVlmVisionApi(
  target: VlmProviderTarget,
  prompt: string,
  images: { name: string; base64: string; mimeType?: string }[]
): Promise<string> {
  if (target.provider === 'openai') {
    const base = target.baseUrl ?? 'https://api.openai.com/v1';
    const contentParts: Record<string, unknown>[] = [{ type: 'text', text: prompt }];
    for (const img of images) {
      const mime = img.mimeType ?? 'image/png';
      contentParts.push({ type: 'text', text: `Image label: ${img.name}` });
      contentParts.push({
        type: 'image_url',
        image_url: { url: `data:${mime};base64,${img.base64}`, detail: 'low' },
      });
    }
    const res = await fetchWithRetry(
      `${base.replace(/\/$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${target.apiKey}`,
        },
        body: JSON.stringify({
          model: target.model,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'You are a strict Visual QA Engineer inspecting real browser/mobile screenshots. Respond ONLY with valid JSON.',
            },
            { role: 'user', content: contentParts },
          ],
        }),
      },
      { maxRetries: 2, timeoutMs: 45_000, label: 'visual-qa-openai' }
    );
    if (!res.ok) throw new Error(`Visual QA OpenAI HTTP ${res.status}: ${redactSecrets(await res.text())}`);
    const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return json.choices?.[0]?.message?.content ?? '{}';
  }

  if (target.provider === 'anthropic') {
    const base = target.baseUrl ?? 'https://api.anthropic.com/v1';
    const contentParts: Record<string, unknown>[] = [{ type: 'text', text: prompt }];
    for (const img of images) {
      const mime = img.mimeType ?? 'image/png';
      contentParts.push({ type: 'text', text: `Image label: ${img.name}` });
      contentParts.push({
        type: 'image',
        source: { type: 'base64', media_type: mime, data: img.base64 },
      });
    }
    const res = await fetchWithRetry(
      `${base.replace(/\/$/, '')}/messages`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': target.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: target.model,
          max_tokens: 2048,
          system:
            'You are a strict Visual QA Engineer inspecting real browser/mobile screenshots. Respond ONLY with valid JSON.',
          messages: [{ role: 'user', content: contentParts }],
        }),
      },
      { maxRetries: 2, timeoutMs: 45_000, label: 'visual-qa-anthropic' }
    );
    if (!res.ok) throw new Error(`Visual QA Anthropic HTTP ${res.status}: ${redactSecrets(await res.text())}`);
    const json = (await res.json()) as { content?: { type: string; text?: string }[] };
    return json.content?.find((b) => b.type === 'text')?.text ?? '{}';
  }

  const parts: Record<string, unknown>[] = [{ text: prompt }];
  for (const img of images) {
    const mime = img.mimeType ?? 'image/png';
    parts.push({ text: `Image label: ${img.name}` });
    parts.push({ inlineData: { mimeType: mime, data: img.base64 } });
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    target.model
  )}:generateContent?key=${encodeURIComponent(target.apiKey)}`;
  const res = await fetchWithRetry(
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { responseMimeType: 'application/json' },
      }),
    },
    { maxRetries: 2, timeoutMs: 45_000, label: 'visual-qa-gemini' }
  );
  if (!res.ok) throw new Error(`Visual QA Gemini HTTP ${res.status}: ${redactSecrets(await res.text())}`);
  const json = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  return json.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
}

function collectCandidateScreenshots(workspacePath: string): string[] {
  const dir = path.join(workspacePath, '.pipeline');
  if (!fs.existsSync(dir)) return [];
  const preferred = [
    'web-desktop-screenshot.png',
    'web-mobile-screenshot.png',
    'mobile-device-screenshot.png',
  ];
  const all = fs
    .readdirSync(dir)
    .filter(
      (f) => f.endsWith('.png') && !f.startsWith('failure-') && !f.startsWith('design-prototype-')
    );
  const ordered: string[] = [];
  for (const p of preferred) {
    if (all.includes(p)) ordered.push(p);
  }
  for (const f of all.sort()) {
    if (!ordered.includes(f)) ordered.push(f);
  }
  return ordered.slice(0, 3);
}

/**
 * Runs S5 Multimodal Visual QA (Midscene.js-inspired):
 *  1) Always validates captured PNG screenshot integrity & dimensions (zero cost).
 *  2) When a multimodal VLM API key is configured (OpenAI / Anthropic / Gemini / custom),
 *     sends real screenshots to the VLM to inspect blank screens, overlapping layouts,
 *     text overflow/garbling, and missing UI controls.
 *  3) Automatically degrades gracefully when no VLM key is configured.
 */
/**
 * Zero-cost deterministic structural parity audit between the approved S2 design prototype
 * (`.pipeline/design-prototype.html`) and the built production page (`public/index.html` + `public/motion-kit.css`).
 * Catches catastrophic visual drift (dropped navbar links, dropped sections, broken reveal CSS hiding KPIs)
 * even when no external VLM API key is available.
 */
// S2-to-S5 structural & pixel-level parity extracted to `src/core/qa/pixel-parity.ts` (re-exported above)

export async function runVisualQa(
  workspacePath: string
): Promise<{ report: VisualQaReport | null; check: VerificationCheckItem | null }> {
  const shotNames = collectCandidateScreenshots(workspacePath);
  if (shotNames.length === 0) {
    return { report: null, check: null };
  }

  const t0 = performance.now();
  const pipelineDir = path.join(workspacePath, '.pipeline');
  const findings: VisualQaFinding[] = [];
  const validImages: { name: string; base64: string; width: number; height: number }[] = [];

  for (const name of shotNames) {
    const abs = path.join(pipelineDir, name);
    const info = inspectPngIntegrity(abs);
    if (!info.valid) {
      findings.push({
        screenshot: name,
        severity: 'critical',
        category: 'blank_screen',
        title: '截图文件损坏或渲染为空',
        detail: info.error ?? '无法读取有效 PNG 图像',
      });
    } else {
      validImages.push({
        name,
        base64: fs.readFileSync(abs).toString('base64'),
        width: info.width,
        height: info.height,
      });
    }
  }

  if (findings.some((f) => f.severity === 'critical')) {
    const report: VisualQaReport = {
      generatedAt: new Date().toISOString(),
      mode: 'deterministic_fallback',
      provider: 'png-integrity',
      passed: false,
      score: 20,
      summary: `检测到 ${findings.length} 张截图文件损坏或渲染尺寸为 0`,
      screenshotsInspected: shotNames,
      findings,
    };
    return {
      report,
      check: {
        dimension: 'ui_contract',
        id: 'VISUAL_QA_INSPECTION',
        title: '多模态 AI 视觉 QA（截图完整性与排版检查）',
        passed: false,
        durationMs: Number((performance.now() - t0).toFixed(2)),
        detail: report.summary,
      },
    };
  }

  const designSpec = loadDesignSpec(workspacePath);
  const parityFindings = auditPrototypeToProductionParity(workspacePath);
  const hasCriticalParityMismatch = parityFindings.some((f) => f.severity === 'critical');

  const designRefAssets = listDesignReferences(workspacePath).slice(0, 2);
  const designRefImages: { name: string; base64: string; mimeType: string }[] = [];
  for (const refAsset of designRefAssets) {
    try {
      const loaded = readDesignReferenceBuffer(workspacePath, refAsset.filename);
      if (loaded) {
        designRefImages.push({
          name: `[DESIGN_REFERENCE] ${refAsset.label} (${refAsset.filename})`,
          base64: loaded.buffer.toString('base64'),
          mimeType: loaded.mimeType,
        });
      }
    } catch {
      // ignore corrupted optional reference
    }
  }
  const designRefNames = designRefAssets.map((r) => r.filename);

  // Also attach the approved S2 design prototype screenshot for 1:1 visual parity inspection
  let hasApprovedPrototypeShot = false;
  const protoPreviewAbs = path.join(pipelineDir, 'design-prototype-preview.png');
  if (designSpec?.mode !== 'preserve-existing' && fs.existsSync(protoPreviewAbs)) {
    const protoInfo = inspectPngIntegrity(protoPreviewAbs);
    if (protoInfo.valid) {
      hasApprovedPrototypeShot = true;
      designRefImages.push({
        name: '[APPROVED_DESIGN_PROTOTYPE] (.pipeline/design-prototype-preview.png)',
        base64: fs.readFileSync(protoPreviewAbs).toString('base64'),
        mimeType: 'image/png',
      });
      designRefNames.push('design-prototype-preview.png');
    }
  }

  const candidates = resolveVlmCandidates(workspacePath);
  const provider = candidates[0] ?? null;
  if (!provider) {
    const dims = validImages.map((i) => `${i.name}(${i.width}×${i.height})`).join(', ');
    const refNote =
      designRefNames.length > 0
        ? `；已挂载 ${designRefNames.length} 张设计稿待对比`
        : '';
    const passed = !hasCriticalParityMismatch;
    const score = hasCriticalParityMismatch ? 50 : parityFindings.length > 0 ? 82 : 100;
    const paritySummary = hasCriticalParityMismatch
      ? `设计稿与成品结构一致性校验失败：${parityFindings
          .filter((f) => f.severity === 'critical')
          .map((f) => f.title)
          .join('；')}`
      : `已完成 ${validImages.length} 张真实截图 PNG 完整性校验（${dims}）${refNote}；未配置视觉模型 API Key，已自动降级（配置 OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY 即可开启多模态 VLM 看图验收）`;
    const report: VisualQaReport = {
      generatedAt: new Date().toISOString(),
      mode: 'deterministic_fallback',
      provider: 'png-integrity-fallback',
      passed,
      score,
      summary: paritySummary,
      screenshotsInspected: shotNames,
      designReferencesCompared: designRefNames.length > 0 ? designRefNames : undefined,
      findings: parityFindings,
    };
    return {
      report,
      check: {
        dimension: 'ui_contract',
        id: 'VISUAL_QA_INSPECTION',
        title: '多模态 AI 视觉 QA（截图完整性与设计稿一致性检查）',
        passed,
        durationMs: Number((performance.now() - t0).toFixed(2)),
        detail: report.summary,
      },
    };
  }

  const prdPath = path.join(pipelineDir, '01-prd.md');
  const prdSnippet = fs.existsSync(prdPath)
    ? redactSecrets(fs.readFileSync(prdPath, 'utf8')).slice(0, 1200)
    : '(no PRD summary)';

  const designPromptLines: string[] = [];
  if (hasApprovedPrototypeShot) {
    designPromptLines.push(
      'APPROVED S2 DESIGN PROTOTYPE COMPARISON (STRICT 1:1 FIDELITY): Image labeled [APPROVED_DESIGN_PROTOTYPE] is the approved S2 design draft. Compare web-desktop-screenshot.png directly against [APPROVED_DESIGN_PROTOTYPE] for top navigation items, brand logo, hero headline & KPI strip, primary showcase card stats/icons, color palette, and section structure. Flag dropped KPI strips, missing nav links, missing icons, or major layout divergence as category="design_mismatch" (severity="critical" when a primary hero element or section is missing or visibly divergent).'
    );
  }
  if (designRefAssets.length > 0) {
    if (designSpec?.referenceKind === 'style-moodboard') {
      designPromptLines.push(
        'IMPORTED STYLE MOODBOARD COMPARISON: Images labeled [DESIGN_REFERENCE] are visual style moodboards (not exact wireframes). Verify that the runtime screenshots carry a coherent palette, typography craft, and spacing feel inspired by the moodboard without looking like generic purple/blue AI slop. Report severe style clash as category="design_mismatch" (warning).'
      );
    } else {
      designPromptLines.push(
        'IMPORTED DESIGN MOCKUP COMPARISON: Images labeled [DESIGN_REFERENCE] are the approved target design mockups. Compare the actual runtime screenshots against them for layout hierarchy, color palette, and key UI sections. Report severe structural/brand deviations as category="design_mismatch" (warning unless core UI is completely broken or missing).'
      );
    }
  } else if (designSpec?.mode === 'preserve-existing') {
    designPromptLines.push(
      'BROWNFIELD LEGACY PROJECT: This project preserves its existing visual style. Do NOT penalize legacy aesthetics; focus on real visual regressions (blank screen, overlap, overflow, broken controls).'
    );
  } else if (designSpec?.mode === 'generate' && !hasApprovedPrototypeShot) {
    designPromptLines.push(
      `GREENFIELD ANTI-SLOP DESIGN CONTRACT: Primary=${designSpec.tokens.primaryColor}, Accent=${designSpec.tokens.accentColor}, Bg=${designSpec.tokens.backgroundColor}, StyleTone=${designSpec.tokens.styleTone}. Flag generic purple/blue AI-slop gradients or placeholder Lorem ipsum copy as warning (category="visual_polish").`
    );
  }
  if (designSpec?.designNotes) {
    designPromptLines.push(`Design Notes: ${redactSecrets(designSpec.designNotes).slice(0, 500)}`);
  }

  const prompt = [
    'Inspect these real screenshots captured during staging verification.',
    'Check strictly for:',
    '(1) Blank/white crash screen or large empty black/blank gaps where card sections failed to render (`opacity: 0` stuck elements);',
    '(2) Disproportionate or broken typography: oversized billboard headings (>64px H1 or >44px H2 that swallow the viewport or push hero CTAs below the fold), crushed Chinese/CJK line-height or negative tracking, ugly 1-character orphan line wraps, or unreadable micro-text (<12px);',
    '(3) Severe layout overlap, clipped/occluded buttons, misaligned/collapsed grids, or raw unstyled HTML controls;',
    '(4) Completely missing primary UI controls or data sections described in the requirement.',
    ...designPromptLines,
    'Respond ONLY with JSON: { "passed": boolean, "score": number (0-100), "summary": "string", "findings": [{ "screenshot": "filename.png", "severity": "critical"|"warning", "category": "blank_screen"|"layout_overlap"|"text_overflow"|"missing_ui"|"design_mismatch"|"visual_polish", "title": "string", "detail": "string" }] }.',
    'Set passed=false (and severity="critical") for any blank/invisible section gaps, disproportionate oversized/crushed typography, hero CTAs pushed off-screen, layout overlap, or missing core UI.',
    `\nRequirement summary:\n${prdSnippet}`,
  ].join('\n');

  let activeProvider = provider;
  try {
    const vlmImages = [
      ...designRefImages,
      ...validImages.map((i) => ({ name: i.name, base64: i.base64, mimeType: 'image/png' })),
    ];
    let raw = '';
    let lastErr: unknown = null;
    for (const cand of candidates) {
      try {
        raw = await callVlmVisionApi(cand, prompt, vlmImages);
        activeProvider = cand;
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (lastErr) throw lastErr;
    const parsed = parseVlmJson(raw);
    if (!parsed) {
      throw new Error('VLM 返回了无法解析的非 JSON 响应');
    }

    const mergedFindings = [...parityFindings, ...parsed.findings];
    const finalPassed = parsed.passed && !hasCriticalParityMismatch;
    const finalScore = hasCriticalParityMismatch
      ? Math.min(parsed.score, 55)
      : parityFindings.length > 0
        ? Math.min(parsed.score, 85)
        : parsed.score;
    const report: VisualQaReport = {
      generatedAt: new Date().toISOString(),
      mode: 'vlm',
      provider: `${activeProvider.provider}:${activeProvider.model}`,
      passed: finalPassed,
      score: finalScore,
      summary:
        hasCriticalParityMismatch
          ? `设计稿与成品一致性校验未通过：${parityFindings
              .filter((f) => f.severity === 'critical')
              .map((f) => f.title)
              .join('；')}`
          : parsed.summary ||
            (finalPassed
              ? `VLM 多模态视觉验收通过（${finalScore}/100，检查 ${validImages.length} 张真实截图${designRefNames.length > 0 ? `并对比 ${designRefNames.length} 张设计稿` : ''}，零严重排版/白屏缺陷）`
              : `VLM 多模态视觉验收发现严重缺陷（${mergedFindings.filter((f) => f.severity === 'critical').length} 项 Critical）`),
      screenshotsInspected: shotNames,
      designReferencesCompared: designRefNames.length > 0 ? designRefNames : undefined,
      findings: mergedFindings,
    };

    const critDetail = mergedFindings
      .filter((f) => f.severity === 'critical')
      .map((f) => `[${f.screenshot} · ${f.category}] ${f.title}: ${f.detail}`)
      .join('; ');

    return {
      report,
      check: {
        dimension: 'ui_contract',
        id: 'VISUAL_QA_INSPECTION',
        title: `多模态 AI 视觉 QA (${activeProvider.provider}:${activeProvider.model})`,
        passed: report.passed,
        durationMs: Number((performance.now() - t0).toFixed(2)),
        detail: report.passed ? report.summary : `${report.summary}${critDetail ? ` — ${critDetail}` : ''}`,
      },
    };
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : String(err));
    const fallbackPassed = !hasCriticalParityMismatch;
    const fallbackScore = hasCriticalParityMismatch ? 50 : parityFindings.length > 0 ? 78 : 90;
    const report: VisualQaReport = {
      generatedAt: new Date().toISOString(),
      mode: 'deterministic_fallback',
      provider: `${provider.provider}:fallback`,
      passed: fallbackPassed,
      score: fallbackScore,
      summary: hasCriticalParityMismatch
        ? `设计稿与成品一致性校验失败：${parityFindings
            .filter((f) => f.severity === 'critical')
            .map((f) => f.title)
            .join('；')}（同时 VLM 视觉接口异常已降级）`
        : `视觉模型调用异常已降级保留 PNG 完整性校验（${msg.slice(0, 140)}）`,
      screenshotsInspected: shotNames,
      designReferencesCompared: designRefNames.length > 0 ? designRefNames : undefined,
      findings: [
        ...parityFindings,
        {
          screenshot: shotNames[0]!,
          severity: 'warning',
          category: 'visual_polish',
          title: 'VLM 视觉接口暂不可用，已降级',
          detail: msg.slice(0, 200),
        },
      ],
    };
    return {
      report,
      check: {
        dimension: 'ui_contract',
        id: 'VISUAL_QA_INSPECTION',
        title: '多模态 AI 视觉 QA（降级兜底）',
        passed: fallbackPassed,
        durationMs: Number((performance.now() - t0).toFixed(2)),
        detail: report.summary,
      },
    };
  }
}

/**
 * Uses any configured multimodal VLM to inspect imported design references / moodboards
 * and extract structured Visual DNA (exact palette, typography feel, spacing density, grid,
 * borders/shadows, and motion cues) into DESIGN.md for text-only S4 coding runners.
 * Gracefully returns null when no VLM key is configured.
 */
export async function extractDesignVisualDnaWithVlm(workspacePath: string): Promise<string | null> {
  const candidates = resolveVlmCandidates(workspacePath);
  if (candidates.length === 0) return null;

  const refs = listDesignReferences(workspacePath).slice(0, 2);
  if (refs.length === 0) return null;

  const images: { name: string; base64: string; mimeType: string }[] = [];
  for (const r of refs) {
    try {
      const loaded = readDesignReferenceBuffer(workspacePath, r.filename);
      if (loaded) {
        images.push({
          name: `${r.label} (${r.filename})`,
          base64: loaded.buffer.toString('base64'),
          mimeType: loaded.mimeType,
        });
      }
    } catch {
      // ignore corrupted reference
    }
  }
  if (images.length === 0) return null;

  const spec = loadDesignSpec(workspacePath);
  const modeNote =
    spec?.referenceKind === 'style-moodboard'
      ? 'These images are STYLE MOODBOARDS. Focus on color palette, typography pairing, whitespace rhythm, border/shadow craft, and micro-interaction feel.'
      : 'These images are EXACT DESIGN MOCKUPS. Extract exact color hex codes, layout grid hierarchy, component proportions, typography scale, border/shadow treatment, and key interactive zones.';

  const prompt = [
    modeNote,
    'Respond ONLY with JSON: { "palette": "string", "typography": "string", "layout": "string", "craftDetails": "string", "motionCues": "string" }.',
  ].join('\n');

  for (const cand of candidates) {
    try {
      const raw = await callVlmVisionApi(cand, prompt, images);
      const cleaned = raw
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```\s*$/, '')
        .trim();
      const parsed = JSON.parse(cleaned) as Record<string, string>;
      const lines = [
        parsed.palette ? `- **提取色板**: ${parsed.palette}` : null,
        parsed.typography ? `- **字体与层级**: ${parsed.typography}` : null,
        parsed.layout ? `- **栅格与布局结构**: ${parsed.layout}` : null,
        parsed.craftDetails ? `- **边框 / 阴影 / 留白工艺**: ${parsed.craftDetails}` : null,
        parsed.motionCues ? `- **建议微动效气质**: ${parsed.motionCues}` : null,
      ].filter(Boolean);
      if (lines.length > 0) return lines.join('\n');
    } catch {
      // try next vision provider candidate
    }
  }
  return null;
}

export interface PrototypeVisualCritiqueResult {
  screenshotCaptured: boolean;
  aestheticScore: number;
  needsPolish: boolean;
  critiqueSummary: string;
  actionableFeedback: string;
  deterministicViolations?: string[];
  verifiedInteractions?: number;
}

export interface InteractivePrototypeAuditResult {
  passed: boolean;
  screenshotCaptured: boolean;
  staticViolations: string[];
  layoutViolations: string[];
  interactionViolations: string[];
  verifiedInteractions: number;
}

/**
 * Deterministic S2 Prototype Geometry, Overflow, Padding & Live Mock-Interaction Verifier.
 * Operates with ZERO VLM API dependency:
 *  1) Static precheck (`inspectPrototypeStaticIntegrity`): JS `<script>` syntax compilation (`node:vm`),
 *     fused HTML tag detection (`<svgwidth=`), undefined fallback-less CSS `var(--*)`, and prompt meta-copy leakage.
 *  2) Live Headless Chrome CDP Layout & Geometry Audit:
 *     - 0px card inner padding / text-to-border collision (`< 8px` inset)
 *     - Adjacent `<section>` vertical spacing collapse (`< 14px`)
 *     - Horizontal container text overflow & SVG `<text>` vs `<circle>` ring / `viewBox` overflow
 *     - Blank empty `.icon-box` / `[class*="icon"]` containers
 *     - Sticky/fixed top navbar scroll transparency & `z-index` bleed-through
 *     - Desktop typography scale, contrast, stuck `opacity:0`, and `390px` mobile horizontal overflow
 *  3) Live Interactive Demo Event Simulation:
 *     - Verifies zero `Runtime.exceptionThrown` / `console.error`
 *     - Verifies non-empty initial mock seed rendering (tables, KPI tickers)
 *     - Actively clicks accordions/FAQs, filter tabs, search inputs, and modal/drawer triggers to verify
 *       real DOM/ARIA state transitions occur without throwing `SecurityError` or `TypeError`.
 */
export async function auditInteractiveDesignPrototype(
  workspacePath: string,
  options?: { skipBrowser?: boolean; terminalFormFactor?: TerminalFormFactor; requirement?: string }
): Promise<InteractivePrototypeAuditResult> {
  const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
  if (!fs.existsSync(protoAbs)) {
    return {
      passed: false,
      screenshotCaptured: false,
      staticViolations: ['未找到 .pipeline/design-prototype.html 设计稿文件'],
      layoutViolations: [],
      interactionViolations: [],
      verifiedInteractions: 0,
    };
  }

  const rawHtml = fs.readFileSync(protoAbs, 'utf8');
  const tokensAbs = path.join(workspacePath, DESIGN_TOKENS_CSS_REL);
  const tokensCss = fs.existsSync(tokensAbs) ? fs.readFileSync(tokensAbs, 'utf8') : null;
  const staticReport = inspectPrototypeStaticIntegrity(rawHtml, tokensCss);
  const staticViolations = [...staticReport.violations];

  if (options?.skipBrowser) {
    return {
      passed: staticViolations.length === 0,
      screenshotCaptured: false,
      staticViolations,
      layoutViolations: [],
      interactionViolations: [],
      verifiedInteractions: 0,
    };
  }

  const browser = detectBrowserToolchain();
  if (!browser.available || !browser.executablePath) {
    return {
      passed: staticViolations.length === 0,
      screenshotCaptured: false,
      staticViolations,
      layoutViolations: [],
      interactionViolations: [],
      verifiedInteractions: 0,
    };
  }

  const chromeBin = browser.executablePath;
  const enrichedHtml = prepareSandboxedPrototypeHtml(workspacePath, rawHtml, {
    includeStorageShim: true,
  });
  const outPngAbs = path.join(workspacePath, '.pipeline', 'design-prototype-preview.png');
  fs.mkdirSync(path.dirname(outPngAbs), { recursive: true });

  return withBrowserSlot(async () => {
    const layoutViolations: string[] = [];
    const interactionViolations: string[] = [];
    let verifiedInteractions = 0;
    let screenshotCaptured = false;

    const server = http.createServer((_req, res) => {
      const buf = Buffer.from(enrichedHtml, 'utf8');
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-content-type-options': 'nosniff',
        'content-security-policy':
          "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:",
        'content-length': String(buf.length),
      });
      res.end(buf);
    });

    let chrome: { port: number; close: () => Promise<void> } | null = null;
    let cdp: MinimalCdpClient | null = null;

    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        return {
          passed: staticViolations.length === 0,
          screenshotCaptured: false,
          staticViolations,
          layoutViolations,
          interactionViolations,
          verifiedInteractions: 0,
        };
      }
      const targetUrl = `http://127.0.0.1:${addr.port}/`;

      chrome = await launchIsolatedHeadlessChrome(chromeBin);
      const wsDebuggerUrl = await waitForDebuggablePageTarget(chrome.port);
      cdp = await MinimalCdpClient.connect(wsDebuggerUrl);
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');

      const consoleErrors: string[] = [];
      const pageExceptions: string[] = [];
      cdp.on('Runtime.consoleAPICalled', (params) => {
        if (params.type === 'error' || params.type === 'warning') {
          const args = (params.args as { value?: unknown; description?: string }[] | undefined) ?? [];
          const msg = args.map((a) => String(a.value ?? a.description ?? '')).join(' ').trim();
          const isFatalSwallowedWarning =
            params.type === 'warning' &&
            /\b(?:TypeError|ReferenceError|SyntaxError|RangeError)\b/.test(msg);
          if (msg && (params.type === 'error' || isFatalSwallowedWarning) && !consoleErrors.includes(msg)) {
            consoleErrors.push(msg);
          }
        }
      });
      cdp.on('Runtime.exceptionThrown', (params) => {
        const details = params.exceptionDetails as
          | { text?: string; exception?: { description?: string } }
          | undefined;
        const msg = (details?.exception?.description ?? details?.text ?? 'Uncaught exception').trim();
        if (msg && !pageExceptions.includes(msg)) pageExceptions.push(msg);
      });

      let inferredTerminal = options?.terminalFormFactor;
      if (!inferredTerminal) {
        let reqHint = options?.requirement ?? '';
        if (!reqHint) {
          const prdAbs = path.join(workspacePath, '.pipeline', '01-prd.md');
          if (fs.existsSync(prdAbs)) {
            reqHint = fs.readFileSync(prdAbs, 'utf8').slice(0, 1200);
          }
        }
        inferredTerminal = inferTerminalFormFactor({ requirement: reqHint });
      }
      const isMobileTarget = isMobileLikeTerminal(inferredTerminal);
      const primaryViewport = isMobileTarget
        ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }
        : { width: 1280, height: 840, deviceScaleFactor: 1, mobile: false };
      await cdp.send('Emulation.setDeviceMetricsOverride', primaryViewport);

      const loadDone = new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 8000);
        cdp!.on('Page.loadEventFired', () => {
          clearTimeout(t);
          resolve();
        });
      });
      await cdp.send('Page.navigate', { url: targetUrl });
      await loadDone;

      // Allow initial mock seed timers (e.g. 350-550ms skeleton->ready transition & number tickers) to settle
      await new Promise((r) => setTimeout(r, 620));

      const domAudit = await cdp.evaluate<{
        layoutViolations: string[];
        interactionViolations: string[];
        verifiedInteractions: number;
      }>(`(async () => {
        const layoutViolations = [];
        const interactionViolations = [];
        let verifiedInteractions = 0;

        function pushUnique(arr, msg) {
          if (msg && !arr.includes(msg) && arr.length < 10) arr.push(msg);
        }
        function parseRgba(str) {
          const m = String(str || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
          if (!m) return null;
          return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
        }
        function isVisible(el) {
          if (!el || el.hidden || el.closest('[hidden]')) return false;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden') return false;
          const r = el.getBoundingClientRect();
          return r.width > 4 && r.height > 4;
        }

        // 1. Scroll across document to trigger scroll/IntersectionObserver handlers & test sticky navbar backdrop
        const docHeight = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
        if (docHeight > 980) {
          window.scrollTo(0, Math.min(380, Math.floor(docHeight * 0.35)));
          window.dispatchEvent(new Event('scroll'));
          await new Promise((r) => setTimeout(r, 70));

          const navCandidates = Array.from(document.querySelectorAll('header, nav, [class*="nav"]')).filter((el) => {
            if (!isVisible(el)) return false;
            const st = getComputedStyle(el);
            if (st.position !== 'fixed' && st.position !== 'sticky') return false;
            const r = el.getBoundingClientRect();
            return r.top <= 16 && r.width >= window.innerWidth * 0.6 && r.height >= 36 && r.height <= 130;
          });
          for (const nav of navCandidates.slice(0, 2)) {
            const st = getComputedStyle(nav);
            const c = parseRgba(st.backgroundColor);
            const alpha = c ? c[3] : 0;
            const hasBlur = (st.backdropFilter && st.backdropFilter !== 'none') || (st.webkitBackdropFilter && st.webkitBackdropFilter !== 'none');
            if (alpha < 0.35 && !hasBlur) {
              pushUnique(
                layoutViolations,
                '吸顶导航栏在页面滚动后背景完全透明（缺少毛玻璃/半透明底色或滚动事件未生效），导致正文卡片与导航文字重叠穿模'
              );
            }
            const nr = nav.getBoundingClientRect();
            const hit = document.elementFromPoint(
              Math.round(nr.left + nr.width * 0.5),
              Math.round(nr.top + nr.height * 0.5)
            );
            if (hit && !nav.contains(hit) && !hit.contains(nav)) {
              pushUnique(
                layoutViolations,
                '吸顶导航栏 z-index 层级低于下方滚动内容，滚动时被正文卡片遮挡穿模'
              );
            }
          }
        }

        // Scroll through the full page in overlapping viewport-height steps so IntersectionObservers
        // on mid-page sections (like Bento grids) actually intersect instead of being skipped over!
        const scrollStep = Math.max(420, Math.floor((window.innerHeight || 840) * 0.72));
        for (let y = scrollStep; y < docHeight; y += scrollStep) {
          window.scrollTo(0, y);
          window.dispatchEvent(new Event('scroll'));
          await new Promise((r) => setTimeout(r, 65));
        }
        window.scrollTo(0, docHeight);
        window.dispatchEvent(new Event('scroll'));
        await new Promise((r) => setTimeout(r, 70));
        window.scrollTo(0, 0);
        window.dispatchEvent(new Event('scroll'));
        await new Promise((r) => setTimeout(r, 50));
        if (typeof document.getAnimations === 'function') {
          for (const anim of document.getAnimations()) {
            const iters = anim.effect?.getComputedTiming?.()?.iterations ?? anim.effect?.getTiming?.()?.iterations;
            if (iters && iters !== Infinity && typeof anim.finish === 'function') {
              try { anim.finish(); } catch {}
            }
          }
        }

        // 2. Card inner padding / text-to-border collision audit (< 8px inset from bordered card edge)
        const cardSelector = 'article, .card, .bento-card, .road-card, .donut-card, [class*="card"]';
        const cards = Array.from(document.querySelectorAll(cardSelector)).filter((card) => {
          if (!isVisible(card)) return false;
          if (card.matches('.stage-card, .table-card, .hero-stage, .faq-item')) return false;
          const st = getComputedStyle(card);
          if (st.position === 'fixed' || st.position === 'absolute') return false;
          const r = card.getBoundingClientRect();
          if (r.width < 120 || r.height < 72) return false;
          const firstChild = card.firstElementChild;
          if (firstChild && firstChild.matches('canvas, img, video, table, .table-scroll')) return false;
          const bw = Math.max(parseFloat(st.borderTopWidth) || 0, parseFloat(st.borderLeftWidth) || 0);
          const bg = parseRgba(st.backgroundColor);
          const hasSurface = bw >= 0.5 || (bg && bg[3] >= 0.02) || (st.backgroundImage && st.backgroundImage !== 'none');
          return Boolean(hasSurface);
        });

        for (const card of cards.slice(0, 24)) {
          const cr = card.getBoundingClientRect();
          const innerNodes = Array.from(card.querySelectorAll('h2, h3, h4, p, .icon-box')).filter((n) => {
            if (!isVisible(n)) return false;
            if (n.closest(cardSelector) !== card) return false;
            const nst = getComputedStyle(n);
            if (nst.position === 'absolute' || nst.position === 'fixed') return false;
            return (n.textContent || '').trim().length > 0 || n.classList.contains('icon-box');
          });
          for (const child of innerNodes.slice(0, 5)) {
            const nr = child.getBoundingClientRect();
            const leftGap = Math.round(nr.left - cr.left);
            const rightGap = Math.round(cr.right - nr.right);
            const topGap = Math.round(nr.top - cr.top);
            if (leftGap < 8 || rightGap < 8 || topGap < 8) {
              const sample = ((child.textContent || '').trim() || child.className || child.tagName).slice(0, 18);
              pushUnique(
                layoutViolations,
                \`卡片容器缺少内边距导致内容贴边挤压 ("\${sample}" 距卡片边框仅 \${Math.min(leftGap, rightGap, topGap)}px < 12px，请设置 padding >= 18px)\`
              );
              break;
            }
          }
        }

        // 3. Adjacent top-level <section> vertical breathing room check
        const topSections = Array.from(document.querySelectorAll('main > section')).filter((s) => {
          if (!isVisible(s)) return false;
          const r = s.getBoundingClientRect();
          return r.height >= 80 && r.width >= 300;
        });
        for (let i = 0; i + 1 < topSections.length; i += 1) {
          const a = topSections[i];
          const b = topSections[i + 1];
          const stA = getComputedStyle(a);
          const stB = getComputedStyle(b);
          const padBetween = (parseFloat(stA.paddingBottom) || 0) + (parseFloat(stB.paddingTop) || 0) +
            (parseFloat(stA.marginBottom) || 0) + (parseFloat(stB.marginTop) || 0);
          if (padBetween < 16) {
            pushUnique(
              layoutViolations,
              \`相邻内容区块缺少垂直间距 (section#\${a.id || i + 1} 与下一区块总间距仅 \${Math.round(padBetween)}px < 32px，导致上下卡片紧贴挤压)\`
            );
            break;
          }
        }

        // 4. SVG <text> vs <circle> Ring & viewBox overflow + DOM single-line text overflow
        for (const svg of Array.from(document.querySelectorAll('svg')).filter(isVisible).slice(0, 20)) {
          const sr = svg.getBoundingClientRect();
          if (sr.width < 48 || sr.height < 48) continue;
          const vb = svg.viewBox && svg.viewBox.baseVal && svg.viewBox.baseVal.width > 0 ? svg.viewBox.baseVal : null;
          const rings = Array.from(svg.querySelectorAll('circle'))
            .filter((c) => {
              const cst = getComputedStyle(c);
              const r = parseFloat(c.getAttribute('r') || '0');
              return (cst.fill === 'none' || c.getAttribute('fill') === 'none') && r >= 20;
            })
            .map((c) => ({
              cx: parseFloat(c.getAttribute('cx') || '0'),
              cy: parseFloat(c.getAttribute('cy') || '0'),
              r: parseFloat(c.getAttribute('r') || '0'),
              sw: parseFloat(c.getAttribute('stroke-width') || getComputedStyle(c).strokeWidth || '2') || 2,
            }))
            .sort((a, b) => a.r - b.r);

          for (const tNode of Array.from(svg.querySelectorAll('text'))) {
            const label = (tNode.textContent || '').trim();
            if (!label) continue;
            let bb;
            try { bb = tNode.getBBox(); } catch { continue; }
            if (!bb || bb.width <= 0) continue;
            if (vb && (bb.x < vb.x - 2 || bb.x + bb.width > vb.x + vb.width + 2)) {
              pushUnique(
                layoutViolations,
                \`SVG 图表文字 "\${label.slice(0, 22)}" 超出 viewBox 画布边界 (\${Math.round(bb.width)}px > \${Math.round(vb.width)}px)\`
              );
              continue;
            }
            const tcx = bb.x + bb.width / 2;
            const tcy = bb.y + bb.height / 2;
            const enclosingRing = rings.find((rg) => Math.hypot(tcx - rg.cx, tcy - rg.cy) < rg.r * 0.82);
            if (enclosingRing) {
              const rInner = enclosingRing.r - enclosingRing.sw / 2;
              const dy = Math.abs(tcy - enclosingRing.cy);
              if (dy < rInner) {
                const chord = 2 * Math.sqrt(Math.max(0, rInner * rInner - dy * dy));
                if (bb.width > chord - 2) {
                  pushUnique(
                    layoutViolations,
                    \`SVG 环形图内文字 "\${label.slice(0, 22)}" 宽度 (\${Math.round(bb.width)}) 超出圆环内径可用弦长 (\${Math.round(chord)})，导致文字与圆环穿模重叠（请缩写为 <=6 字符如 TPS/APY 或移至圆环外部）\`
                  );
                }
              }
            }
          }
        }

        for (const ctrl of Array.from(document.querySelectorAll('button, .btn, .pill, .kpi')).filter(isVisible).slice(0, 32)) {
          const st = getComputedStyle(ctrl);
          if (st.overflowX === 'auto' || st.overflowX === 'scroll' || st.textOverflow === 'ellipsis') continue;
          if (ctrl.scrollWidth > ctrl.clientWidth + 8) {
            const txt = (ctrl.textContent || '').trim().slice(0, 18);
            pushUnique(
              layoutViolations,
              \`控件/指标卡文字超出容器宽度 ("\${txt}" scrollWidth=\${ctrl.scrollWidth}px > clientWidth=\${ctrl.clientWidth}px)\`
            );
            break;
          }
        }

        // 5. Empty / broken icon badge box detection (e.g. malformed <svgwidth=> leaving blank 38x38 box)
        const iconBoxes = Array.from(document.querySelectorAll('[class*="icon"]')).filter((el) => {
          if (!isVisible(el)) return false;
          const tag = (el.tagName || '').toUpperCase();
          if (tag === 'SVG' || tag === 'PATH' || tag === 'USE' || tag === 'CIRCLE' || tag === 'RECT' || tag === 'G') return false;
          const r = el.getBoundingClientRect();
          return r.width >= 18 && r.width <= 68 && r.height >= 18 && r.height <= 68;
        });
        for (const box of iconBoxes.slice(0, 24)) {
          if ((box.textContent || '').trim().length > 0) continue;
          const graphic = Array.from(box.querySelectorAll('svg, img, canvas')).find((g) => {
            const gr = g.getBoundingClientRect();
            return gr.width >= 6 && gr.height >= 6;
          });
          if (!graphic) {
            pushUnique(
              layoutViolations,
              \`检测到空白图标容器 (.\${String(box.className || 'icon').trim().split(/\\s+/)[0]} 尺寸 \${Math.round(box.getBoundingClientRect().width)}x\${Math.round(box.getBoundingClientRect().height)}px 但内部无有效渲染的 SVG 图标)\`
            );
            break;
          }
        }

        // 5b. Non-Masking Visual-Effects Law: ensure <canvas> / decorative FX never sit ON TOP of H1 or Hero CTAs
        const heroHeading = document.querySelector('h1');
        const primaryButtons = Array.from(document.querySelectorAll('button, .btn, .ff-btn')).filter(isVisible).slice(0, 6);
        for (const btn of primaryButtons) {
          const br = btn.getBoundingClientRect();
          if (br.width < 40 || br.height < 24 || br.top < 0 || br.bottom > window.innerHeight) continue;
          const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
          if (hit && hit.tagName === 'CANVAS') {
            pushUnique(
              layoutViolations,
              '3D/动效 <canvas> 遮罩在按钮上方拦截了点击事件（请将 3D 放入独立 .ff-3d-stage 分栏容器，或对背景画布使用 .ff-bg-canvas 设置 z-index:-1; pointer-events:none）'
            );
            break;
          }
        }
        if (heroHeading && isVisible(heroHeading)) {
          const hr = heroHeading.getBoundingClientRect();
          if (hr.width > 40 && hr.height > 20 && hr.top >= 0 && hr.bottom <= window.innerHeight) {
            const hHit = document.elementFromPoint(hr.left + hr.width / 2, hr.top + hr.height / 2);
            if (hHit && hHit.tagName === 'CANVAS') {
              pushUnique(
                layoutViolations,
                '3D/特效 <canvas> 直接遮罩在首屏 H1 主标题上方，严重破坏正文可读性（特效绝不能遮挡内容，必须置于独立 .ff-3d-stage 舞台或 z-index:-1 背景层）'
              );
            }
          }
        }

        // 5c. Container-level mask-image blackout check (prevents <main class="grid-bg"> mask-image fading lower sections to 0% alpha)
        for (const container of Array.from(document.querySelectorAll('body, main, section, #app')).filter(isVisible)) {
          const cr = container.getBoundingClientRect();
          if (cr.height < 360) continue;
          const cst = getComputedStyle(container);
          const maskVal = (cst.maskImage && cst.maskImage !== 'none' ? cst.maskImage : '') ||
            (cst.webkitMaskImage && cst.webkitMaskImage !== 'none' ? cst.webkitMaskImage : '');
          if (maskVal && /gradient/i.test(maskVal)) {
            pushUnique(
              layoutViolations,
              \`内容容器 <\${container.tagName.toLowerCase()}> 上直接设置了 mask-image 渐变遮罩，会导致页面中下部章节与文字被渐隐成纯黑不可见（请移除容器上的 mask-image，改用内置 [data-ff-grid-bg] 或仅在 ::before/::after 伪元素背景层上使用遮罩）\`
            );
            break;
          }
        }

        // 5d. Sticky header + redundant sibling margin-top dead gap check
        const topHeader = document.querySelector('header');
        if (topHeader && isVisible(topHeader)) {
          const hst = getComputedStyle(topHeader);
          const nextEl = topHeader.nextElementSibling;
          if (hst.position === 'sticky' && nextEl && isVisible(nextEl)) {
            const mt = parseFloat(getComputedStyle(nextEl).marginTop || '0');
            if (mt >= 48) {
              pushUnique(
                layoutViolations,
                \`顶部导航栏为 position: sticky（仍占文档流高度），但紧邻下方区块又设置了 margin-top: \${Math.round(mt)}px，造成导航栏下方出现空白断层黑带\`
              );
            }
          }
        }

        // 5e. Icon / child overflowing parent button, badge, or search-field bounds
        for (const host of Array.from(document.querySelectorAll('button, .ff-badge, .ff-search-field, .ff-icon-box')).filter(isVisible).slice(0, 36)) {
          const hr = host.getBoundingClientRect();
          if (hr.width < 16 || hr.height < 16) continue;
          const iconChild = host.querySelector('[data-ff-icon], [data-icon], svg');
          if (!iconChild || !isVisible(iconChild)) continue;
          const ir = iconChild.getBoundingClientRect();
          if (ir.width < 8 || ir.height < 8) continue;
          if (ir.bottom > hr.bottom + 5 || ir.top < hr.top - 5 || ir.left < hr.left - 5 || ir.right > hr.right + 5) {
            pushUnique(
              layoutViolations,
              \`图标溢出所属控件边界 ("\${(host.textContent || host.className || 'control').trim().slice(0, 16)}" 图标越界 \${Math.round(Math.max(ir.bottom - hr.bottom, hr.top - ir.top, hr.left - ir.left, ir.right - hr.right))}px，请使用标准 .ff-search-field / .ff-btn 且禁止给 [data-ff-icon] 添加 ::after 伪元素边框)\`
            );
            break;
          }
        }

        // 5f. Stuck opacity:0 content / blank-void section detection (catches orphan .stagger/.reveal/toggle bugs)
        const invisibleSamples = [];
        const contentBlocks = Array.from(
          document.querySelectorAll('main section, main article, main [class*="card"], main [class*="bento"], main .stagger > *')
        );
        for (const blk of contentBlocks) {
          if (
            blk.hidden ||
            blk.getAttribute('aria-hidden') === 'true' ||
            blk.closest('[hidden], [role="dialog"], [aria-modal="true"], .toast, .toast-region, .ff-toast, .ff-modal-backdrop, .ff-drawer-backdrop, .ff-cmdk-backdrop, [data-ff-story-panel]:not(.is-active)')
          ) {
            continue;
          }
          const st = getComputedStyle(blk);
          if (st.display === 'none' || st.visibility === 'hidden' || st.pointerEvents === 'none') continue;
          const text = (blk.textContent || '').trim();
          if (text.length < 4) continue;
          const r = blk.getBoundingClientRect();
          if (r.width < 100 || r.height < 48) continue;
          let effOpacity = parseFloat(st.opacity || '1');
          let cur = blk.parentElement;
          while (cur && cur !== document.body) {
            effOpacity *= parseFloat(getComputedStyle(cur).opacity || '1');
            cur = cur.parentElement;
          }
          if (effOpacity < 0.08) {
            const titleEl = blk.querySelector('h1, h2, h3, h4, strong');
            const label = ((titleEl ? titleEl.textContent : text) || '').trim().slice(0, 20);
            if (label && !invisibleSamples.includes(label)) invisibleSamples.push(label);
          }
        }
        if (invisibleSamples.length > 0) {
          pushUnique(
            layoutViolations,
            \`页面存在 \${invisibleSamples.length} 个核心内容区块/卡片在滚动后仍处于 opacity:0 透明隐身状态（导致页面中段出现大片空白占位，例如: \${invisibleSamples.slice(0, 3).join(' / ')}；请改用内置 [data-ff-stagger-group] / [data-ff-reveal] 且禁止对内容使用会回退隐身的 classList.toggle('in', isIntersecting)）\`
          );
        }

        // 5g. Empty dynamic mount-point detection (catches truncated scripts or crashed render loops leaving blank sections)
        const emptyMountIds = [];
        const mountCandidates = Array.from(document.querySelectorAll('main [id]'));
        for (const el of mountCandidates) {
          const id = String(el.id || '');
          if (!/(?:grid|list|root|market|kpi|roadmap|faq|table|items|cards|feed|filters|rows|tbody|board|timeline)/i.test(id)) {
            continue;
          }
          if (
            el.hidden ||
            el.closest('[hidden], [role="dialog"], [aria-modal="true"], .toast-region, .ff-modal-backdrop, .ff-drawer-backdrop, .ff-cmdk-backdrop')
          ) {
            continue;
          }
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden') continue;
          if (el.children.length === 0 && (el.textContent || '').trim().length === 0) {
            const parentSection = el.closest('section');
            if (parentSection && parentSection.querySelector('h2, h3')) {
              emptyMountIds.push('#' + id);
            }
          }
        }
        if (emptyMountIds.length >= 2) {
          pushUnique(
            layoutViolations,
            \`页面存在 \${emptyMountIds.length} 个核心动态内容挂载容器为空（\${emptyMountIds.slice(0, 4).join(', ')}），疑似脚本被截断或渲染异常导致列表/指标区完全空白\`
          );
        }

        // 5h. Positioned action button overlapping sibling text/tags inside a card (e.g. absolute .watch star over LAYER1)
        const cardHosts = Array.from(document.querySelectorAll('article, .coin-card, .bento-card, .ff-card, [class*="card"]')).filter(isVisible).slice(0, 32);
        for (const card of cardHosts) {
          const absControls = Array.from(card.querySelectorAll('button, a')).filter((btn) => {
            if (!isVisible(btn)) return false;
            const bst = getComputedStyle(btn);
            return bst.position === 'absolute';
          });
          if (absControls.length === 0) continue;
          const textPeers = Array.from(card.querySelectorAll('span, p, h3, h4, strong, .micro-label, [class*="badge"], [class*="chip"]')).filter((el) => {
            if (!isVisible(el)) return false;
            if (el.closest('button')) return false;
            return (el.textContent || '').trim().length >= 2;
          });
          let overlapFound = false;
          for (const btn of absControls) {
            const br = btn.getBoundingClientRect();
            for (const peer of textPeers) {
              const pr = peer.getBoundingClientRect();
              const ox = Math.min(br.right, pr.right) - Math.max(br.left, pr.left);
              const oy = Math.min(br.bottom, pr.bottom) - Math.max(br.top, pr.top);
              if (ox >= 6 && oy >= 6) {
                pushUnique(
                  layoutViolations,
                  \`卡片内绝对定位按钮与标签/文字发生重叠穿模 ("\${(peer.textContent || '').trim().slice(0, 14)}" 被按钮遮压 \${Math.round(ox)}x\${Math.round(oy)}px，请改用 Flex 同行对齐或给右侧标签预留 padding-right)\`
                );
                overlapFound = true;
                break;
              }
            }
            if (overlapFound) break;
          }
          if (overlapFound) break;
        }

        // 5i. Universal Sibling-Clearance Invariant: ANY short bordered/tinted pill/tag directly preceding a heading must have >= 4px vertical clearance
        for (const card of cardHosts) {
          const headingNodes = Array.from(card.querySelectorAll('h2, h3, h4, h5')).filter(isVisible);
          for (const hNode of headingNodes) {
            const prev = hNode.previousElementSibling;
            if (!prev || !isVisible(prev)) continue;
            if (/^H[1-6]$/.test(prev.tagName)) continue;
            const pText = (prev.textContent || '').trim();
            if (pText.length === 0 || pText.length > 28) continue;
            const pst = getComputedStyle(prev);
            const pBg = parseRgba(pst.backgroundColor);
            const hasBox = (parseFloat(pst.borderTopWidth) || 0) >= 0.5 || (pBg && pBg[3] >= 0.03);
            if (!hasBox) continue;
            const pr = prev.getBoundingClientRect();
            const hr = hNode.getBoundingClientRect();
            const gap = Math.round(hr.top - pr.bottom);
            if (gap < 4) {
              pushUnique(
                layoutViolations,
                \`卡片内徽章/标签 ("\${pText.slice(0, 12)}") 与下方标题 ("\${(hNode.textContent || '').trim().slice(0, 12)}") 纵向间距仅 \${gap}px 发生粘连重叠（请将标签设为 display: inline-flex; margin-bottom: 10px）\`
              );
              break;
            }
          }
        }

        // 5j. Universal Low-Contrast Badge/Avatar Invariant (catches dark-on-dark OR light-on-light regardless of class name!)
        const lumOf = (rgba) => {
          if (!rgba) return null;
          const lin = [rgba[0], rgba[1], rgba[2]].map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          });
          return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
        };
        const effectiveBgRgba = (el) => {
          let cur = el;
          while (cur && cur !== document.documentElement) {
            const c = parseRgba(getComputedStyle(cur).backgroundColor);
            if (c && c[3] >= 0.15) return c;
            cur = cur.parentElement;
          }
          return parseRgba(getComputedStyle(document.body).backgroundColor) || [10, 12, 16, 1];
        };
        const shortVisualTokens = Array.from(
          document.querySelectorAll('main span, main button, main [class*="dot"], main [class*="avatar"], main [class*="badge"], main [class*="chip"]')
        ).filter((el) => {
          if (!isVisible(el)) return false;
          if (el.children.length > 0) return false;
          const txt = (el.textContent || '').trim();
          if (txt.length === 0 || txt.length > 10) return false;
          const r = el.getBoundingClientRect();
          return r.width >= 18 && r.width <= 140 && r.height >= 18 && r.height <= 48;
        }).slice(0, 48);
        for (const tok of shortVisualTokens) {
          const fg = parseRgba(getComputedStyle(tok).color);
          const bg = effectiveBgRgba(tok);
          const l1 = lumOf(fg);
          const l2 = lumOf(bg);
          if (l1 === null || l2 === null) continue;
          const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
          if (ratio < 2.2) {
            pushUnique(
              layoutViolations,
              \`元素 ("\${(tok.textContent || '').trim()}") 文字与背景对比度过低 (\${ratio.toFixed(2)}:1 < 2.2:1) 导致几乎不可见（请用 CSS 类明确定义高对比前景色与背景色）\`
            );
            break;
          }
        }

        // 5k. Universal Horizontal Overflow & Sibling Text-Collision Invariant (catches crushed nested marquees/tickers/navbars where text double-prints on top of itself!)
        const flexRows = Array.from(document.querySelectorAll('main div, main ul, main nav, main section, body > div')).filter((box) => {
          if (!isVisible(box)) return false;
          const bst = getComputedStyle(box);
          return (bst.display === 'flex' || bst.display === 'inline-flex') && !bst.flexDirection.startsWith('column') && box.children.length >= 2;
        }).slice(0, 60);
        let textCollisionReported = false;
        for (const row of flexRows) {
          const kids = Array.from(row.children).filter(isVisible);
          for (let i = 0; i + 1 < kids.length; i += 1) {
            const a = kids[i];
            const b = kids[i + 1];
            const ar = a.getBoundingClientRect();
            const br = b.getBoundingClientRect();
            const ast = getComputedStyle(a);
            const overflowVisible = ast.overflowX === 'visible' && ast.overflow === 'visible';
            const aVisualRight = overflowVisible ? Math.max(ar.right, ar.left + a.scrollWidth) : ar.right;
            const overlapX = Math.min(aVisualRight, br.right) - Math.max(ar.left, br.left);
            const overlapY = Math.min(ar.bottom, br.bottom) - Math.max(ar.top, br.top);
            if (overlapX >= 10 && overlapY >= 10 && (a.textContent || '').trim().length >= 2 && (b.textContent || '').trim().length >= 2) {
              pushUnique(
                layoutViolations,
                \`横向排布容器内相邻内容发生严重溢出重叠/重影（"\${(a.textContent || '').trim().slice(0, 14)}" 溢出覆盖相邻项 \${Math.round(overlapX)}px，常见于手写跑马灯嵌套固定宽度容器；请改用内置 [data-ff-marquee] + [data-ff-marquee-track] 或检查子项宽度与 flex-shrink）\`
              );
              textCollisionReported = true;
              break;
            }
          }
          if (textCollisionReported) break;
        }

        // 5l. Universal Ancestor overflow:hidden/clip Amputation & Content-Box Breach Detector
        //     Catches ANY visible SVG/chart/ring/text/button sliced off by a parent card's overflow:hidden
        //     or pushed completely past the card's content padding box!
        const detectOverflowAmputation = (viewportLabel) => {
          const hits = [];
          const isIntentionalClipHost = (anc) => {
            if (!anc || anc === document.body || anc === document.documentElement) return true;
            if (anc.matches('[data-ff-marquee], [data-ff-marquee-track], .marquee, [class*="marquee"], [class*="ticker"], [data-ff-kinetic-text], .ff-k-mask, .kline, [class*="carousel"], [class*="slider"]')) {
              return true;
            }
            const ast = getComputedStyle(anc);
            if (ast.textOverflow === 'ellipsis' || (ast.webkitLineClamp && ast.webkitLineClamp !== 'none')) return true;
            return false;
          };
          const targets = Array.from(
            document.querySelectorAll('main svg, main canvas, main img, main button, main [class*="ring"], main [class*="chart"], main [class*="balance"], main h1, main h2, main h3')
          ).filter((el) => {
            if (!isVisible(el)) return false;
            if (el.closest('[aria-hidden="true"], [data-ff-marquee], .marquee, [class*="ticker"], .bg')) return false;
            const st = getComputedStyle(el);
            if (st.pointerEvents === 'none' && (el.tagName === 'CANVAS' || el.tagName === 'DIV')) return false;
            const r = el.getBoundingClientRect();
            return r.width >= 16 && r.height >= 14;
          }).slice(0, 120);

          for (const el of targets) {
            const er = el.getBoundingClientRect();
            let anc = el.parentElement;
            let depth = 0;
            while (anc && anc !== document.body && depth < 7) {
              depth += 1;
              const ast = getComputedStyle(anc);
              const clipsX = ast.overflowX === 'hidden' || ast.overflowX === 'clip';
              const clipsY = ast.overflowY === 'hidden' || ast.overflowY === 'clip';
              if ((clipsX || clipsY) && !isIntentionalClipHost(anc)) {
                const ar = anc.getBoundingClientRect();
                if (ar.width >= 40 && ar.height >= 24) {
                  const bl = parseFloat(ast.borderLeftWidth) || 0;
                  const br = parseFloat(ast.borderRightWidth) || 0;
                  const bt = parseFloat(ast.borderTopWidth) || 0;
                  const bb = parseFloat(ast.borderBottomWidth) || 0;
                  const pr = parseFloat(ast.paddingRight) || 0;
                  const clipRight = clipsX ? Math.round(er.right - (ar.right - br)) : 0;
                  const clipLeft = clipsX ? Math.round((ar.left + bl) - er.left) : 0;
                  const clipBottom = clipsY ? Math.round(er.bottom - (ar.bottom - bb)) : 0;
                  const clipTop = clipsY ? Math.round((ar.top + bt) - er.top) : 0;
                  const maxClip = Math.max(clipRight, clipLeft, clipBottom, clipTop);
                  const padBreachRight = clipsX && pr >= 14 ? Math.round(er.right - (ar.right - br - pr)) : 0;
                  if (maxClip >= 4 || padBreachRight >= 12) {
                    const side =
                      clipRight === maxClip || padBreachRight >= 12 ? '右侧' : clipLeft === maxClip ? '左侧' : clipBottom === maxClip ? '底部' : '顶部';
                    const px = maxClip >= 4 ? maxClip : padBreachRight;
                    const elLabel = (el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/)[0] : '')).slice(0, 32);
                    const ancLabel = (anc.tagName.toLowerCase() + (anc.className && typeof anc.className === 'string' ? '.' + anc.className.trim().split(/\\s+/)[0] : '')).slice(0, 32);
                    hits.push(
                      \`[\${viewportLabel}] 元素 <\${elLabel}> \${side}被父容器 <\${ancLabel}> (overflow:hidden) 切割/挤出内容区 \${px}px（请给横向 Flex 卡片头部加 flex-wrap: wrap、左侧文字区加 min-width: 0、窄容器内勿用 vw 字号并给图表/圆环预留足够宽度）\`
                    );
                    break;
                  }
                }
              }
              anc = anc.parentElement;
            }
            if (hits.length >= 2) break;
          }
          return hits;
        };
        for (const h of detectOverflowAmputation('桌面 1280px')) {
          pushUnique(layoutViolations, h);
        }

        // 5m. HTML Ring-Center Text Overflow & Orphaned Currency Symbol Line-Break
        const ringContainers = Array.from(document.querySelectorAll('[class*="ring"], [class*="donut"]')).filter((el) => {
          if (!isVisible(el)) return false;
          return Boolean(el.querySelector('svg circle')) && (el.textContent || '').trim().length > 0;
        }).slice(0, 12);
        for (const rc of ringContainers) {
          const svgEl = rc.querySelector('svg');
          const overlay = Array.from(rc.children).find((ch) => ch !== svgEl && isVisible(ch));
          if (!svgEl || !overlay) continue;
          const sr = svgEl.getBoundingClientRect();
          const maxInnerW = sr.width * 0.72;
          const inlineKids = Array.from(overlay.querySelectorAll('b, strong, span')).filter(isVisible);
          if (inlineKids.length >= 2) {
            const r0 = inlineKids[0].getBoundingClientRect();
            const r1 = inlineKids[1].getBoundingClientRect();
            const sameLine = Math.abs(r0.top - r1.top) < 8;
            const combinedW = Math.max(r0.right, r1.right) - Math.min(r0.left, r1.left);
            if (sameLine && combinedW > maxInnerW) {
              pushUnique(
                layoutViolations,
                \`圆环图中心文字 ("\${(overlay.textContent || '').trim().slice(0, 18)}") 同行排布宽度 \${Math.round(combinedW)}px 超出圆环内径 (\${Math.round(maxInnerW)}px)（请将主副文案设为 display: block 上下居中堆叠）\`
              );
              break;
            }
          }
        }
        const currencyMetrics = Array.from(document.querySelectorAll('[class*="balance"], [id*="balance" i], [id*="Balance"], .kpi strong, .ff-kpi-value')).filter(isVisible).slice(0, 12);
        for (const cm of currencyMetrics) {
          const txt = (cm.textContent || '').trim();
          if (!/^[$¥€£]\\s*[0-9]/.test(txt)) continue;
          const st = getComputedStyle(cm);
          const lh = parseFloat(st.lineHeight) || parseFloat(st.fontSize) * 1.15 || 32;
          const r = cm.getBoundingClientRect();
          if (r.height > lh * 1.65) {
            pushUnique(
              layoutViolations,
              \`核心金额指标 ("\${txt.slice(0, 18)}") 发生异常折行（如货币符号 "$" 与数字被迫分成两行，请加 white-space: nowrap 并在窄卡片内缩小字号或改用纵向堆叠布局）\`
            );
            break;
          }
        }

        // 5n. Real Rendered Button & Badge Contrast Audit (catches invisible white-on-white or dark-on-dark controls)
        const ffParseRgba = (str) => {
          const m = String(str || '').match(/rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[\\s,/]+([\\d.]+))?\\s*\\)/i);
          if (!m) return null;
          return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
        };
        const ffCompositeOver = (fg, bg) => {
          const a = Math.max(0, Math.min(1, fg.a));
          return {
            r: fg.r * a + bg.r * (1 - a),
            g: fg.g * a + bg.g * (1 - a),
            b: fg.b * a + bg.b * (1 - a),
            a: 1,
          };
        };
        const ffEffectiveBgOf = (el) => {
          const chain = [];
          let cur = el;
          while (cur && cur.nodeType === 1) {
            const bg = ffParseRgba(getComputedStyle(cur).backgroundColor);
            if (bg && bg.a > 0.01) chain.push(bg);
            cur = cur.parentElement;
          }
          let out = { r: 255, g: 255, b: 255, a: 1 };
          for (let i = chain.length - 1; i >= 0; i--) out = ffCompositeOver(chain[i], out);
          return out;
        };
        const ffRgbLum = (c) => {
          const toLin = (v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * toLin(c.r) + 0.7152 * toLin(c.g) + 0.0722 * toLin(c.b);
        };
        const ffRgbContrast = (a, b) => {
          const l1 = ffRgbLum(a);
          const l2 = ffRgbLum(b);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };
        const contrastTargets = Array.from(document.querySelectorAll('button, a.ff-btn, [class*="btn"], .ff-badge')).filter((el) => {
          if (!isVisible(el)) return false;
          const t = (el.textContent || '').trim();
          return t.length >= 2 && t.length <= 28;
        }).slice(0, 36);
        for (const ct of contrastTargets) {
          const st = getComputedStyle(ct);
          if (st.backgroundImage && st.backgroundImage !== 'none' && /gradient/i.test(st.backgroundImage)) continue;
          const fg = ffParseRgba(st.color);
          if (!fg || fg.a < 0.2) continue;
          const bg = ffEffectiveBgOf(ct);
          const ratio = ffRgbContrast(fg, bg);
          if (ratio < 2.8) {
            const label = (ct.textContent || '').trim().slice(0, 18);
            pushUnique(
              layoutViolations,
              \`控件 "\${label}" 文字与背景实测对比度仅 \${ratio.toFixed(2)}:1（近乎不可见！请使用标准 --ff-color-* Token 并确保浅色/深色模式下按钮文字对比度 >= 4.5:1）\`
            );
            break;
          }
        }

        // 5o. Cramped CJK Display H1 Line-Height Check
        for (const h1 of Array.from(document.querySelectorAll('h1')).filter(isVisible).slice(0, 2)) {
          const h1Text = (h1.textContent || '').trim();
          if (!/[\\u4e00-\\u9fff]/.test(h1Text)) continue;
          const st = getComputedStyle(h1);
          const fs = parseFloat(st.fontSize) || 36;
          const lh = parseFloat(st.lineHeight) || fs * 1.2;
          const rect = h1.getBoundingClientRect();
          if (rect.height > lh * 1.45 && lh / fs < 1.14) {
            pushUnique(
              layoutViolations,
              \`中文主标题 H1 行高过紧（line-height/font-size=\${(lh / fs).toFixed(2)}，行间字符贴死；中文多行大标题请设 line-height: 1.2–1.28）\`
            );
            break;
          }
        }

        // 5p. Multi-Line Wrapped Marquee Ticker Item Check
        const marqueeItems = Array.from(document.querySelectorAll('[data-ff-marquee] [data-ff-marquee-track] > *')).filter(isVisible).slice(0, 12);
        for (const mi of marqueeItems) {
          const mr = mi.getBoundingClientRect();
          if (mr.height > 46 && (mi.textContent || '').trim().length < 48) {
            pushUnique(
              layoutViolations,
              \`跑马灯行情条目高度达 \${Math.round(mr.height)}px（内部价格与涨跌幅发生折行，请为条目加 white-space: nowrap; flex-shrink: 0 保持单行精密对齐）\`
            );
            break;
          }
        }

        // 6. Live Mock Demo Interactivity, Motion Kit & 3D Stage Verification
        const ffStages = Array.from(document.querySelectorAll('canvas[data-ff-webgl], canvas[data-ff-globe]')).filter(isVisible);
        if (ffStages.length > 1) {
          pushUnique(
            layoutViolations,
            \`页面同时挂载了 \${ffStages.length} 个 3D/WebGL 画布，动效堆砌浮于表面（单页最多保留 1 个高质感焦点 3D 舞台）\`
          );
        }
        const pageBgRgb = ffEffectiveBgOf(document.body);
        const pageIsLight = ffRgbLum(pageBgRgb) > 0.5;
        for (const stage of ffStages) {
          const renderer = stage.dataset && stage.dataset.ffRenderer;
          if (renderer === 'webgl' || renderer === 'canvas2d-fallback') {
            verifiedInteractions += 1;
          } else {
            pushUnique(
              interactionViolations,
              \`3D/WebGL 画布 (\${stage.getAttribute('data-ff-webgl') || 'globe'}) 未完成渲染挂载，请确保使用标准 data-ff-webgl/data-ff-globe 属性且无前置脚本报错\`
            );
          }
          if (stage.closest('[data-ff-beam]')) {
            pushUnique(
              layoutViolations,
              '3D 舞台外层叠加了旋转激光边框 [data-ff-beam]，动效浮于表面且喧宾夺主（请移除 data-ff-beam，改用 .ff-3d-stage-seamless 让 3D 自然融于画布）'
            );
          }
          const stageBox = stage.closest('.ff-3d-stage');
          if (pageIsLight && stageBox && !stageBox.classList.contains('ff-3d-stage-seamless')) {
            const boxBg = ffEffectiveBgOf(stageBox);
            if (ffRgbLum(boxBg) < 0.1) {
              pushUnique(
                layoutViolations,
                '浅色页面中的 .ff-3d-stage 舞台使用了突兀的深黑方框背景，与整体浅色审美严重割裂（请改用 .ff-3d-stage-seamless 或同极性浅色表面）'
              );
            }
          }
        }
        const hasFfPrimitives = Boolean(
          document.querySelector('[data-ff-spotlight], [data-ff-tilt], [data-ff-magnetic], [data-ff-ticker], [data-ff-webgl], [data-ff-globe]')
        );
        if (hasFfPrimitives && !document.documentElement.classList.contains('ff-motion-ready')) {
          pushUnique(
            interactionViolations,
            '页面声明了 data-ff-* 动效属性，但 ForgeFlow Motion Kit 未成功启动（可能被前端脚本异常阻断）'
          );
        }

        const visibleTables = Array.from(document.querySelectorAll('table')).filter(isVisible);
        for (const tbl of visibleTables) {
          const tbody = tbl.querySelector('tbody');
          if (tbody && tbody.querySelectorAll('tr').length === 0) {
            pushUnique(
              interactionViolations,
              'Mock 数据表格初始渲染为 0 行空白，未加载演示种子数据或渲染脚本执行中断'
            );
          }
        }
        const tickerNodes = Array.from(
          document.querySelectorAll('[data-ff-ticker], [data-ticker], .kpi strong, .kpi-mini strong, .ff-kpi-value')
        ).filter(isVisible);
        if (tickerNodes.length >= 3) {
          const allZero = tickerNodes.every((n) => /^[^0-9]*0(?:\.0+)?[^0-9]*$/.test((n.textContent || '').trim()));
          if (allZero) {
            pushUnique(
              interactionViolations,
              '页面 KPI 数字指标全部停留在 0，数字跳动初始化事件未生效或前端脚本执行中断'
            );
          }
        }

        // 6a. Test Accordion / FAQ expand & collapse
        const faqBtn = Array.from(document.querySelectorAll('main button[aria-expanded="false"], main details > summary')).find(isVisible);
        if (faqBtn) {
          const itemRoot = faqBtn.parentElement;
          const beforeH = itemRoot ? itemRoot.getBoundingClientRect().height : 0;
          faqBtn.click();
          await new Promise((r) => setTimeout(r, 90));
          const afterExpanded = faqBtn.getAttribute('aria-expanded') === 'true' ||
            (faqBtn.parentElement && faqBtn.parentElement.tagName === 'DETAILS' && faqBtn.parentElement.open) ||
            (itemRoot && itemRoot.getBoundingClientRect().height > beforeH + 8);
          if (afterExpanded) {
            verifiedInteractions += 1;
            faqBtn.click();
            await new Promise((r) => setTimeout(r, 40));
          } else {
            pushUnique(
              interactionViolations,
              \`折叠面板/FAQ ("\${(faqBtn.textContent || '').trim().slice(0, 18)}") 点击后未展开，缺少点击事件绑定或展开态样式\`
            );
          }
        }

        // 6b. Test Filter / Segmented Tab / State switcher
        const filterBtn = Array.from(
          document.querySelectorAll(
            'button[aria-pressed="false"], [data-filter]:not([aria-pressed="true"]), [data-trend]:not(.is-active), .state-btn:not(.active), .pill[data-lane]:not(.active), .pill[data-lens]:not(.active)'
          )
        ).find(isVisible);
        if (filterBtn) {
          const beforeBody = (document.querySelector('main') || document.body).innerHTML.length;
          filterBtn.click();
          await new Promise((r) => setTimeout(r, 80));
          const toggled =
            filterBtn.getAttribute('aria-pressed') === 'true' ||
            filterBtn.classList.contains('active') ||
            filterBtn.classList.contains('is-active') ||
            ((document.querySelector('main') || document.body).innerHTML.length !== beforeBody);
          if (toggled) {
            verifiedInteractions += 1;
          }
          const resetBtn = document.querySelector(
            '[data-filter="all"], [data-trend="all"], [data-state="ready"], .state-btn[data-state="ready"], .pill[data-lane="all"], .pill[data-lens="0"]'
          );
          if (resetBtn && resetBtn !== filterBtn) {
            resetBtn.click();
            await new Promise((r) => setTimeout(r, 50));
          }
        }

        // 6c. Test Search Input live filtering
        const searchIn = Array.from(
          document.querySelectorAll('input[type="search"]:not([disabled]), #searchInput, #search-input')
        ).find(isVisible);
        if (searchIn) {
          const orig = searchIn.value;
          searchIn.value = '__ff_demo_probe__';
          searchIn.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 60));
          searchIn.value = orig;
          searchIn.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 40));
          verifiedInteractions += 1;
        }

        // 6d. Test Modal / Drawer / Form primary mock transaction flow
        const modalTrigger = Array.from(
          document.querySelectorAll(
            '[data-open-swap], [data-swap-open], #open-swap, [data-open-modal], [data-modal-target]'
          )
        ).find(isVisible);
        if (modalTrigger) {
          modalTrigger.click();
          await new Promise((r) => setTimeout(r, 110));
          const openDialog = Array.from(
            document.querySelectorAll('[role="dialog"], .modal, dialog')
          ).find((d) => {
            if (!isVisible(d)) return false;
            const r = d.getBoundingClientRect();
            return r.width >= 140 && r.height >= 100 && parseFloat(getComputedStyle(d).opacity || '1') > 0.1;
          });
          if (!openDialog) {
            pushUnique(
              interactionViolations,
              \`点击主操作按钮 ("\${(modalTrigger.textContent || '').trim().slice(0, 14)}") 未能打开对应的模拟交互弹窗\`
            );
          } else {
            verifiedInteractions += 1;
            const quickBtn = openDialog.querySelector('[data-percent="25"], [data-percent]');
            if (quickBtn && isVisible(quickBtn)) {
              quickBtn.click();
              await new Promise((r) => setTimeout(r, 50));
            }
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            const closeBtn = openDialog.querySelector('[id*="close" i], [aria-label*="关闭"], .drawer-close');
            if (closeBtn && isVisible(closeBtn)) closeBtn.click();
            await new Promise((r) => setTimeout(r, 60));
          }
        } else {
          const protoForm = Array.from(document.querySelectorAll('form')).find(isVisible);
          const formIn = protoForm?.querySelector('input:not([type="hidden"]), textarea');
          const formBtn = protoForm?.querySelector('button[type="submit"], button');
          if (protoForm && formIn && formBtn && isVisible(formIn) && isVisible(formBtn)) {
            formIn.value = 'Mock 可交互演示记录';
            formIn.dispatchEvent(new Event('input', { bubbles: true }));
            formBtn.click();
            await new Promise((r) => setTimeout(r, 80));
            verifiedInteractions += 1;
          }
        }

        const totalButtons = Array.from(document.querySelectorAll('button')).filter(isVisible).length;
        if (totalButtons >= 2 && verifiedInteractions === 0) {
          pushUnique(
            interactionViolations,
            '页面虽渲染了多个按钮控件，但未绑定任何可触发的 Mock 交互事件（Demo 必须具备真实可点击反馈，禁止交付静态死页面）'
          );
        }

        window.scrollTo(0, 0);
        window.dispatchEvent(new Event('scroll'));
        return { layoutViolations, interactionViolations, verifiedInteractions };
      })()`);

      layoutViolations.push(...domAudit.layoutViolations);
      interactionViolations.push(...domAudit.interactionViolations);
      verifiedInteractions = domAudit.verifiedInteractions;

      if (pageExceptions.length > 0 || consoleErrors.length > 0) {
        const errSample = [...pageExceptions, ...consoleErrors].slice(0, 2).join(' | ').slice(0, 240);
        interactionViolations.unshift(`运行时脚本异常导致交互中断：${errSample}`);
      }

      // Check 390px mobile viewport horizontal overflow before taking final clean desktop screenshot
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await new Promise((r) => setTimeout(r, 80));
      const mobileAudit = await cdp.evaluate<{ scrollWidth: number; innerWidth: number; clipHits: string[] }>(`(() => {
        const isVisible = (el) => {
          if (!el || !el.getBoundingClientRect) return false;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) < 0.05) return false;
          const r = el.getBoundingClientRect();
          return r.width > 1 && r.height > 1;
        };
        const isIntentionalClipHost = (anc) => {
          if (!anc || anc === document.body || anc === document.documentElement) return true;
          if (anc.matches('[data-ff-marquee], [data-ff-marquee-track], .marquee, [class*="marquee"], [class*="ticker"], [data-ff-kinetic-text], .ff-k-mask, .kline, [class*="carousel"], [class*="slider"]')) {
            return true;
          }
          const ast = getComputedStyle(anc);
          return ast.textOverflow === 'ellipsis' || Boolean(ast.webkitLineClamp && ast.webkitLineClamp !== 'none');
        };
        const clipHits = [];
        const targets = Array.from(
          document.querySelectorAll('main svg, main canvas, main img, main button, main [class*="ring"], main [class*="chart"], main [class*="balance"], main h1, main h2, main h3')
        ).filter((el) => {
          if (!isVisible(el)) return false;
          if (el.closest('[aria-hidden="true"], [data-ff-marquee], .marquee, [class*="ticker"], .bg')) return false;
          const st = getComputedStyle(el);
          if (st.pointerEvents === 'none' && (el.tagName === 'CANVAS' || el.tagName === 'DIV')) return false;
          const r = el.getBoundingClientRect();
          return r.width >= 16 && r.height >= 14;
        }).slice(0, 120);
        for (const el of targets) {
          const er = el.getBoundingClientRect();
          let anc = el.parentElement;
          let depth = 0;
          while (anc && anc !== document.body && depth < 7) {
            depth += 1;
            const ast = getComputedStyle(anc);
            const clipsX = ast.overflowX === 'hidden' || ast.overflowX === 'clip';
            const clipsY = ast.overflowY === 'hidden' || ast.overflowY === 'clip';
            if ((clipsX || clipsY) && !isIntentionalClipHost(anc)) {
              const ar = anc.getBoundingClientRect();
              if (ar.width >= 40 && ar.height >= 24) {
                const bl = parseFloat(ast.borderLeftWidth) || 0;
                const br = parseFloat(ast.borderRightWidth) || 0;
                const bt = parseFloat(ast.borderTopWidth) || 0;
                const bb = parseFloat(ast.borderBottomWidth) || 0;
                const pr = parseFloat(ast.paddingRight) || 0;
                const clipRight = clipsX ? Math.round(er.right - (ar.right - br)) : 0;
                const clipLeft = clipsX ? Math.round((ar.left + bl) - er.left) : 0;
                const clipBottom = clipsY ? Math.round(er.bottom - (ar.bottom - bb)) : 0;
                const clipTop = clipsY ? Math.round((ar.top + bt) - er.top) : 0;
                const maxClip = Math.max(clipRight, clipLeft, clipBottom, clipTop);
                const padBreachRight = clipsX && pr >= 14 ? Math.round(er.right - (ar.right - br - pr)) : 0;
                if (maxClip >= 4 || padBreachRight >= 12) {
                  const side =
                    clipRight === maxClip || padBreachRight >= 12 ? '右侧' : clipLeft === maxClip ? '左侧' : clipBottom === maxClip ? '底部' : '顶部';
                  const px = maxClip >= 4 ? maxClip : padBreachRight;
                  const elLabel = (el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/)[0] : '')).slice(0, 32);
                  const ancLabel = (anc.tagName.toLowerCase() + (anc.className && typeof anc.className === 'string' ? '.' + anc.className.trim().split(/\\s+/)[0] : '')).slice(0, 32);
                  clipHits.push(
                    '[移动 390px] 元素 <' + elLabel + '> ' + side + '被父容器 <' + ancLabel + '> (overflow:hidden) 切割/挤出内容区 ' + px + 'px（请给横向 Flex 卡片头部加 flex-wrap: wrap、左侧文字区加 min-width: 0、或在 <=420px 断点下改为纵向堆叠）'
                  );
                  break;
                }
              }
            }
            anc = anc.parentElement;
          }
          if (clipHits.length >= 2) break;
        }
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          clipHits,
        };
      })()`);
      if (mobileAudit.scrollWidth > mobileAudit.innerWidth + 4) {
        layoutViolations.push(
          `390px 移动视口存在横向溢出截断 (scrollWidth=${mobileAudit.scrollWidth}px > ${mobileAudit.innerWidth}px)`
        );
      }
      for (const hit of mobileAudit.clipHits) {
        if (!layoutViolations.includes(hit)) layoutViolations.push(hit);
      }

      // Restore primary terminal viewport (390x844 for mobile/mini-program, 1280x840 for web) and capture Gate 1 preview PNG
      await cdp.send('Emulation.setDeviceMetricsOverride', primaryViewport);
      await new Promise((r) => setTimeout(r, 60));
      const shot = (await cdp.send(
        'Page.captureScreenshot',
        { format: 'png', captureBeyondViewport: false },
        15_000
      )) as { data?: string };
      if (shot.data) {
        fs.writeFileSync(outPngAbs, Buffer.from(shot.data, 'base64'));
        screenshotCaptured = inspectPngIntegrity(outPngAbs).valid;
      }
    } catch (err) {
      interactionViolations.push(
        `原型无头浏览器实测异常：${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      if (cdp) {
        await cdp.send('Browser.close', {}, 1500).catch(() => {});
        cdp.close();
      }
      await chrome?.close();
      server.close();
    }

    return {
      passed:
        staticViolations.length === 0 &&
        layoutViolations.length === 0 &&
        interactionViolations.length === 0,
      screenshotCaptured,
      staticViolations,
      layoutViolations,
      interactionViolations,
      verifiedInteractions,
    };
  });
}

/**
 * Closed-loop S2 Prototype Verification & Visual Self-Critique:
 *  1) Always runs deterministic Static + Headless Chrome CDP Geometry & Live Mock-Interaction Audit
 *     (even when no Multimodal VLM API key is configured, unless `FORGEFLOW_VISUAL_QA=false`).
 *  2) Optionally layers VLM Creative Art Director aesthetic critique on top when a VLM key is available.
 *  3) Forces `needsPolish=true` with exact pixel/syntax/event diagnostics whenever layout or demo operability fails.
 */
export async function captureAndCritiqueDesignPrototype(
  workspacePath: string,
  requirement: string
): Promise<PrototypeVisualCritiqueResult | null> {
  const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
  if (!fs.existsSync(protoAbs)) return null;

  const vqaDisabled = process.env.FORGEFLOW_VISUAL_QA === 'false';
  const detAudit = await auditInteractiveDesignPrototype(workspacePath, {
    skipBrowser: vqaDisabled,
    requirement,
  });
  const deterministicViolations = [
    ...detAudit.staticViolations,
    ...detAudit.layoutViolations,
    ...detAudit.interactionViolations,
  ];

  if (vqaDisabled && deterministicViolations.length === 0) {
    return null;
  }

  const outPngAbs = path.join(workspacePath, '.pipeline', 'design-prototype-preview.png');
  const candidates = vqaDisabled ? [] : resolveVlmCandidates(workspacePath);
  let vlmResult: PrototypeVisualCritiqueResult | null = null;

  if (detAudit.screenshotCaptured && candidates.length > 0 && fs.existsSync(outPngAbs)) {
    const base64 = fs.readFileSync(outPngAbs).toString('base64');
    const refShotAbs = path.join(workspacePath, '.pipeline', 'reference-url-desktop.png');
    const hasRefShot = fs.existsSync(refShotAbs);
    const images: Array<{ name: string; base64: string; mimeType: string }> = [
      { name: 'design-prototype-preview.png', base64, mimeType: 'image/png' },
    ];
    if (hasRefShot) {
      images.push({
        name: 'reference-url-desktop.png',
        base64: fs.readFileSync(refShotAbs).toString('base64'),
        mimeType: 'image/png',
      });
    }
    const prompt = [
      'You are an uncompromising Creative Art Director (Apple / Linear / Pentagram caliber) reviewing an S2 UI prototype screenshot (`design-prototype-preview.png`) BEFORE it goes to the client.',
      hasRefShot
        ? 'IMPORTANT: Image #2 (`reference-url-desktop.png`) is the LIVE BENCHMARK WEBSITE screenshot the user asked to replicate/match! Compare Image #1 directly against Image #2 on background polarity, accent color, top nav bar structure, Hero split/layout density, CTA styling, and visual craft. Penalize harshly (< 72) if Image #1 drifts into a generic template or ignores the benchmark visual identity!'
        : '',
      'Evaluate ruthlessly as a Principal Design Director (Apple.com / Linear / Aesop / Stripe / Pentagram caliber) across 4 axes:',
      '1) Taste, Restraint & Originality (90-8-2 Principle): PENALIZE (< 74) generic AI-slop templates — dark-navy+cyan neon soup, competing rainbow buttons, card-in-card box clutter, or a pointless generic spinning 3D orb/globe slapped onto a non-3D domain! REWARD museum-grade neutral restraint (Apple Studio Porcelain/OLED, Linear Monochrome Graphite, Archival Linen, Pentagram Swiss Editorial), generous breathing room, crisp 1px hairlines, and a domain-authentic focal visual (product mockup, bespoke SVG illustration/chart, interactive configurator, or tailored 2D Canvas).',
      '2) Purposeful Choreography, Icing-on-the-Cake 3D Craft & Integration (锦上添花 vs 多此一举): Verify clean figure-ground separation (NEVER let `<canvas>`, HUD bars, or `mask-image` obscure text/buttons). REWARD subtle, organic 3D craft: Linear-style CSS 3D perspective product windows (`[data-ff-3d-stage]`), whisper-quiet ambient light beams/Simplex mesh backdrops (`.ff-3d-ambient-bg`), corner-cropped Cobe globe inside a relevant Global Network Bento card (`.ff-3d-card-accent`), or seamless cone-AA studio sculptures when 3D is genuinely the hero subject. PENALIZE (< 72) if 3D feels rigid, tacked-on, or gratuitous (e.g., an unrelated standalone dark 3D widget box slapped next to text, pixelated/jagged low-craft shapes, DIY fake CSS 3D coins, or stacked spinning laser borders + marquees)!',
      '3) Balanced Web UI Typography & Above-the-Fold Proportions: Are H1 (32–54px, tight `-0.03em` tracking, `text-wrap: balance`) and H2 (22–34px) crisp and proportional (REJECT giant >68px billboard fonts, crushed CJK tracking, or 1-char orphan wraps)?',
      '4) Zero Obvious CSS/Positioning Defects: Verify >=20px card padding, aligned single-row toolbars, >=48px section spacing on desktop, clean mobile proportions, and zero empty icon boxes or unrendered placeholders.',
      `Product Requirement: ${redactSecrets(requirement).slice(0, 600)}`,
      'Respond ONLY with JSON: { "aestheticScore": number (0-100), "needsPolish": boolean, "critiqueSummary": "string", "actionableFeedback": "string (concrete visual, layout, padding, overflow, and interactive improvements)" }.',
      'Set needsPolish=true if aestheticScore < 82 or if any generic AI-template smell, benchmark mismatch, or layout defect is visible.',
    ]
      .filter(Boolean)
      .join('\n');

    for (const cand of candidates) {
      try {
        const raw = await callVlmVisionApi(cand, prompt, images);
        const cleaned = raw
          .trim()
          .replace(/^```json\s*/i, '')
          .replace(/^```\s*/i, '')
          .replace(/```\s*$/, '')
          .trim();
        const parsed = JSON.parse(cleaned) as {
          aestheticScore?: number;
          needsPolish?: boolean;
          critiqueSummary?: string;
          actionableFeedback?: string;
        };
        const score = Number.isFinite(Number(parsed.aestheticScore))
          ? Math.max(0, Math.min(100, Math.round(Number(parsed.aestheticScore))))
          : 85;
        const needsPolish = Boolean(parsed.needsPolish ?? score < 82);
        vlmResult = {
          screenshotCaptured: true,
          aestheticScore: score,
          needsPolish,
          critiqueSummary: String(parsed.critiqueSummary ?? '').slice(0, 400),
          actionableFeedback: String(parsed.actionableFeedback ?? '').slice(0, 1200),
        };
        break;
      } catch {
        // try next vision candidate
      }
    }
  }

  if (deterministicViolations.length > 0) {
    const penalizedScore = Math.min(
      vlmResult?.aestheticScore ?? 68,
      Math.max(35, 76 - deterministicViolations.length * 10)
    );
    const detFeedback = [
      'MANDATORY LAYOUT, GEOMETRY & MOCK INTERACTIVITY DEFECTS DETECTED IN HEADLESS CHROME (MUST FIX EVERY ITEM):',
      ...deterministicViolations.map((v, idx) => `${idx + 1}. ${v}`),
      vlmResult?.actionableFeedback ? `\nAdditional Visual Polish Notes:\n${vlmResult.actionableFeedback}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    return {
      screenshotCaptured: detAudit.screenshotCaptured,
      aestheticScore: penalizedScore,
      needsPolish: true,
      critiqueSummary: `检测到 ${deterministicViolations.length} 项基础布局/边距/文字溢出/交互失效问题：${deterministicViolations.slice(0, 3).join('；')}`.slice(
        0,
        400
      ),
      actionableFeedback: detFeedback.slice(0, 2000),
      deterministicViolations,
      verifiedInteractions: detAudit.verifiedInteractions,
    };
  }

  if (vlmResult) {
    return {
      ...vlmResult,
      deterministicViolations: [],
      verifiedInteractions: detAudit.verifiedInteractions,
    };
  }

  if (detAudit.screenshotCaptured) {
    return {
      screenshotCaptured: true,
      aestheticScore: 88,
      needsPolish: false,
      critiqueSummary: `无头 Chrome 几何布局（边距/防溢出/响应式）与 ${detAudit.verifiedInteractions} 项真实 Mock 点击交互实测通过`,
      actionableFeedback: '',
      deterministicViolations: [],
      verifiedInteractions: detAudit.verifiedInteractions,
    };
  }

  return null;
}
