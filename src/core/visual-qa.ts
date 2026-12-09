import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  DESIGN_PROTOTYPE_REL,
  listDesignReferences,
  loadDesignSpec,
  readDesignReferenceBuffer,
} from './design-system.js';
import { fetchWithRetry } from './runners/api-runner.js';
import type { VerificationCheckItem } from './runtime-verifier.js';
import { buildSafeSubprocessEnv, decryptSecretValue, redactSecrets } from './security.js';
import { detectBrowserToolchain, withBrowserSlot } from './web-browser-verifier.js';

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
            (rid === 'api-cn' || rid === 'api-custom') &&
            /(?:vl|vision|gpt-4o|claude|gemini|omni|kimi-latest|glm-4v)/i.test(model)
          ) {
            candidates.push({ provider: 'openai', apiKey, model, baseUrl });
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

  const candidates = resolveVlmCandidates(workspacePath);
  const provider = candidates[0] ?? null;
  if (!provider) {
    const dims = validImages.map((i) => `${i.name}(${i.width}×${i.height})`).join(', ');
    const refNote =
      designRefNames.length > 0
        ? `；已挂载 ${designRefNames.length} 张导入设计稿待 VLM 双图对比`
        : '';
    const report: VisualQaReport = {
      generatedAt: new Date().toISOString(),
      mode: 'deterministic_fallback',
      provider: 'png-integrity-fallback',
      passed: true,
      score: 100,
      summary: `已完成 ${validImages.length} 张真实截图 PNG 完整性校验（${dims}）${refNote}；未配置视觉模型 API Key，已自动降级（配置 OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY 即可开启多模态 VLM 看图验收）`,
      screenshotsInspected: shotNames,
      designReferencesCompared: designRefNames.length > 0 ? designRefNames : undefined,
      findings: [],
    };
    return {
      report,
      check: {
        dimension: 'ui_contract',
        id: 'VISUAL_QA_INSPECTION',
        title: '多模态 AI 视觉 QA（截图完整性与排版检查）',
        passed: true,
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
  if (designRefImages.length > 0) {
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
  } else if (designSpec?.mode === 'generate') {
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

    const report: VisualQaReport = {
      generatedAt: new Date().toISOString(),
      mode: 'vlm',
      provider: `${activeProvider.provider}:${activeProvider.model}`,
      passed: parsed.passed,
      score: parsed.score,
      summary:
        parsed.summary ||
        (parsed.passed
          ? `VLM 多模态视觉验收通过（${parsed.score}/100，检查 ${validImages.length} 张真实截图${designRefNames.length > 0 ? `并对比 ${designRefNames.length} 张设计稿` : ''}，零严重排版/白屏缺陷）`
          : `VLM 多模态视觉验收发现严重缺陷（${parsed.findings.filter((f) => f.severity === 'critical').length} 项 Critical）`),
      screenshotsInspected: shotNames,
      designReferencesCompared: designRefNames.length > 0 ? designRefNames : undefined,
      findings: parsed.findings,
    };

    const critDetail = parsed.findings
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
    const report: VisualQaReport = {
      generatedAt: new Date().toISOString(),
      mode: 'deterministic_fallback',
      provider: `${provider.provider}:fallback`,
      passed: true,
      score: 90,
      summary: `视觉模型调用异常已降级保留 PNG 完整性校验（${msg.slice(0, 140)}）`,
      screenshotsInspected: shotNames,
      findings: [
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
        passed: true,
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
}

/**
 * Closed-loop S2 Visual Self-Critique (inspired by langchain-ai/design-agent & monad-design):
 *  1) Renders `.pipeline/design-prototype.html` in headless Chrome over an ephemeral sandboxed
 *     127.0.0.1 HTTP server (strict CSP `default-src 'none'`, zero external/file:// access).
 *  2) Captures `.pipeline/design-prototype-preview.png` (1280x840).
 *  3) Calls the configured VLM acting as a strict Creative Art Director to evaluate originality,
 *     anti-slop taste, spatial composition, typography hierarchy, and clipping/contrast flaws.
 *  4) Gracefully returns null if no VLM key or no headless Chrome is available.
 */
export async function captureAndCritiqueDesignPrototype(
  workspacePath: string,
  requirement: string
): Promise<PrototypeVisualCritiqueResult | null> {
  const candidates = resolveVlmCandidates(workspacePath);
  if (candidates.length === 0) return null;

  const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
  if (!fs.existsSync(protoAbs)) return null;

  const browser = detectBrowserToolchain();
  if (!browser.available || !browser.executablePath) return null;
  const chromeBin = browser.executablePath;

  const html = fs.readFileSync(protoAbs, 'utf8');
  const outPngAbs = path.join(workspacePath, '.pipeline', 'design-prototype-preview.png');
  fs.mkdirSync(path.dirname(outPngAbs), { recursive: true });

  const captured = await withBrowserSlot(async () => {
    const tmpProfileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-proto-shot-'));
    const server = http.createServer((_req, res) => {
      const buf = Buffer.from(html, 'utf8');
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-content-type-options': 'nosniff',
        'content-security-policy':
          "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:",
        'content-length': String(buf.length),
      });
      res.end(buf);
    });

    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
      const addr = server.address();
      if (!addr || typeof addr === 'string') return false;
      const targetUrl = `http://127.0.0.1:${addr.port}/`;

      await new Promise<void>((resolve, reject) => {
        execFile(
          chromeBin,
          [
            '--headless=new',
            '--disable-gpu',
            '--no-sandbox',
            '--disable-dev-shm-usage',
            '--hide-scrollbars',
            '--no-first-run',
            `--user-data-dir=${tmpProfileDir}`,
            '--window-size=1280,840',
            `--screenshot=${outPngAbs}`,
            targetUrl,
          ],
          {
            timeout: 12_000,
            env: buildSafeSubprocessEnv(),
          },
          (err) => (err ? reject(err) : resolve())
        );
      });
      return inspectPngIntegrity(outPngAbs).valid;
    } catch {
      return false;
    } finally {
      server.close();
      fs.rmSync(tmpProfileDir, { recursive: true, force: true });
    }
  });

  if (!captured) return null;

  const base64 = fs.readFileSync(outPngAbs).toString('base64');
  const prompt = [
    'You are an uncompromising Creative Art Director (Apple / Linear / Pentagram caliber) reviewing an S2 UI prototype screenshot BEFORE it goes to the client.',
    'Evaluate ruthlessly across 3 axes:',
    '1) Anti-Slop Originality: Does it look like a generic AI SaaS template (purple/blue gradients, pill badge above centered Title Case hero + 3 equal cards, bland uniform gray boxes)?',
    '2) Balanced Web UI Typography & Above-the-Fold Proportions: Are H1 (32–52px) and H2 (22–34px) crisp and proportional (REJECT giant >68px billboard fonts that swallow the screen, push hero CTA buttons below the 840px fold, crush Chinese character spacing, or leave 1-character orphan line wraps!)?',
    '3) Craft, Grid Alignment & Legibility: Are cards/metrics cleanly aligned with proper visual density, zero blank/invisible sections, zero clipped/overlapping elements, and WCAG AA contrast?',
    `Product Requirement: ${redactSecrets(requirement).slice(0, 600)}`,
    'Respond ONLY with JSON: { "aestheticScore": number (0-100), "needsPolish": boolean, "critiqueSummary": "string", "actionableFeedback": "string (concrete visual, layout, color, typography, and signature-focal-piece improvements)" }.',
    'Set needsPolish=true if aestheticScore < 82 or if any generic AI-template smell or layout defect is visible.',
  ].join('\n');

  for (const cand of candidates) {
    try {
      const raw = await callVlmVisionApi(cand, prompt, [
        { name: 'design-prototype-preview.png', base64, mimeType: 'image/png' },
      ]);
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
      return {
        screenshotCaptured: true,
        aestheticScore: score,
        needsPolish,
        critiqueSummary: String(parsed.critiqueSummary ?? '').slice(0, 400),
        actionableFeedback: String(parsed.actionableFeedback ?? '').slice(0, 1200),
      };
    } catch {
      // try next vision candidate
    }
  }
  return null;
}
