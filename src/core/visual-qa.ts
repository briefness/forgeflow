import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { OVERLAP_AND_CLIP_AUDIT_JS, SCROLLED_HEADER_AND_PROGRESS_AUDIT_JS, buildSectionPolarityAndCanvasAuditJs } from './qa/dom-geometry-checks.js';
import { allowsMandatoryLoginGate } from './qa/mobile-store-compliance.js';
import { auditPrototypeToProductionParity, comparePrototypeToProductionPixels } from './qa/pixel-parity.js';
import {
  CAPTURE_PROTOTYPE_DOM_LOCK_JS,
  WAIT_FOR_ASYNC_UI_SETTLE_JS,
  savePrototypeDomLock,
  type PrototypeDomLock,
} from './qa/prototype-dom-lock.js';
import { auditRenderedPixelColorHarmony } from './design/color-harmony.js';
import { captureInteractiveStateAudit } from './qa/interactive-state-qa.js';
import {
  DESIGN_PROTOTYPE_REL, DESIGN_TOKENS_CSS_REL, inspectPrototypeStaticIntegrity,
  listDesignReferences, loadDesignSpec, prepareSandboxedPrototypeHtml, readDesignReferenceBuffer,
} from './design-system.js';
import { fetchWithRetry, isAnthropicProtocolUrl } from './runners/api-runner.js';
import type { VerificationCheckItem } from './runtime-verifier.js';
import { decryptSecretValue, redactSecrets } from './security.js';
import { inferTerminalFormFactor, isMobileLikeTerminal, type TerminalFormFactor } from './profiles/terminal-standards.js';
import { getTerminalTypographySpec } from './profiles/terminal-typography.js';
import { detectBrowserToolchain, withPlaywrightPage } from './web-browser-verifier.js';

export { auditPrototypeToProductionParity, comparePrototypeToProductionPixels };

export type VisualQaSeverity = 'critical' | 'warning';
export type VisualQaCategory = 'blank_screen' | 'layout_overlap' | 'text_overflow' | 'missing_ui' | 'design_mismatch' | 'visual_polish';
export interface VisualQaFinding { screenshot: string; severity: VisualQaSeverity; category: VisualQaCategory; title: string; detail: string; }
export interface VisualQaReport {
  generatedAt: string; mode: 'vlm' | 'deterministic_fallback'; provider: string; passed: boolean; score: number;
  summary: string; screenshotsInspected: string[]; designReferencesCompared?: string[]; findings: VisualQaFinding[];
}
export interface PrototypeVisualCritiqueResult {
  screenshotCaptured: boolean; aestheticScore: number; needsPolish: boolean; critiqueSummary: string;
  actionableFeedback: string; deterministicViolations?: string[]; verifiedInteractions?: number;
  scoringMode?: 'vlm' | 'deterministic';
}
export interface InteractivePrototypeAuditResult {
  passed: boolean; screenshotCaptured: boolean; staticViolations: string[];
  layoutViolations: string[]; interactionViolations: string[]; verifiedInteractions: number;
}

interface VlmTarget { provider: 'openai' | 'anthropic' | 'gemini'; apiKey: string; model: string; baseUrl?: string; }

const VALID_CATS = new Set<VisualQaCategory>(['blank_screen', 'layout_overlap', 'text_overflow', 'missing_ui', 'design_mismatch', 'visual_polish']);
const stripFence = (s: string) => s.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();

function inspectPngIntegrity(filePath: string) {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 24) return { valid: false, width: 0, height: 0, bytes: buf.length, error: 'PNG 文件过小或为空' };
    if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return { valid: false, width: 0, height: 0, bytes: buf.length, error: '文件头不是合法 PNG 格式' };
    const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20);
    if (!width || !height) return { valid: false, width: 0, height: 0, bytes: buf.length, error: 'PNG 宽高为 0，疑似渲染异常' };
    return { valid: true, width, height, bytes: buf.length };
  } catch (err) {
    return { valid: false, width: 0, height: 0, bytes: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

function resolveVlmCandidates(workspacePath?: string): VlmTarget[] {
  if (process.env.FORGEFLOW_VISUAL_QA === 'false') return [];
  const customBase = process.env.FORGEFLOW_VISUAL_QA_BASE_URL?.trim();
  const customKey = process.env.FORGEFLOW_VISUAL_QA_API_KEY?.trim();
  if (customBase && customKey) {
    return [{ provider: 'openai', apiKey: customKey, model: process.env.FORGEFLOW_VISUAL_QA_MODEL?.trim() || 'gpt-4o-mini', baseUrl: customBase }];
  }
  const out: VlmTarget[] = [];
  if (workspacePath) {
    const dbPath = path.resolve(workspacePath, '../../forgeflow.sqlite');
    if (fs.existsSync(dbPath)) {
      let db: DatabaseSync | null = null;
      try {
        db = new DatabaseSync(dbPath, { readOnly: true });
        for (const r of db.prepare('SELECT runner_id, api_key_enc, base_url, model FROM runner_configs WHERE enabled = 1').all() as Record<string, unknown>[]) {
          const rid = String(r.runner_id ?? ''), enc = String(r.api_key_enc ?? '');
          const apiKey = enc ? decryptSecretValue(enc).trim() : '';
          if (!apiKey) continue;
          const model = String(r.model ?? '').trim(), baseUrl = r.base_url ? String(r.base_url).trim() : undefined;
          if (rid === 'api-openai') out.push({ provider: 'openai', apiKey, model: model || 'gpt-4o-mini', baseUrl });
          else if (rid === 'api-anthropic') out.push({ provider: 'anthropic', apiKey, model: model || 'claude-sonnet-4-20250514', baseUrl });
          else if (rid === 'api-gemini') out.push({ provider: 'gemini', apiKey, model: model || 'gemini-2.5-flash' });
          else if (rid.startsWith('api-') && /(?:vl|vision|gpt-4o|gpt-4\.1|gpt-5|claude|gemini|omni|kimi-latest|kimi-k2\.5|glm-4(?:\.\d)?v|doubao-seed|doubao-1\.5-vision|doubao-vision|minimax-01|step-1v|internvl)/i.test(model)) {
            out.push({ provider: baseUrl && isAnthropicProtocolUrl(baseUrl) ? 'anthropic' : 'openai', apiKey, model, baseUrl });
          }
        }
      } catch { /* ignore */ } finally { db?.close(); }
    }
  }
  const envModel = process.env.FORGEFLOW_VISUAL_QA_MODEL?.trim();
  if (process.env.OPENAI_API_KEY?.trim()) out.push({ provider: 'openai', apiKey: process.env.OPENAI_API_KEY.trim(), model: envModel || 'gpt-4o-mini', baseUrl: process.env.OPENAI_BASE_URL?.trim() });
  if (process.env.ANTHROPIC_API_KEY?.trim()) out.push({ provider: 'anthropic', apiKey: process.env.ANTHROPIC_API_KEY.trim(), model: envModel || 'claude-sonnet-4-20250514', baseUrl: process.env.ANTHROPIC_BASE_URL?.trim() });
  if (process.env.GEMINI_API_KEY?.trim()) out.push({ provider: 'gemini', apiKey: process.env.GEMINI_API_KEY.trim(), model: envModel || 'gemini-2.5-flash' });
  return out;
}

function parseVlmJson(raw: string) {
  const cleaned = stripFence(raw);
  let parsed: { passed?: boolean; score?: number; summary?: string; findings?: Partial<VisualQaFinding>[] } | null = null;
  try { parsed = JSON.parse(cleaned); } catch {
    const s = cleaned.indexOf('{'), e = cleaned.lastIndexOf('}');
    if (s >= 0 && e > s) try { parsed = JSON.parse(cleaned.slice(s, e + 1)); } catch { return null; }
  }
  if (!parsed) return null;
  const findings: VisualQaFinding[] = (Array.isArray(parsed.findings) ? parsed.findings : [])
    .filter((f) => typeof f?.title === 'string' && typeof f?.detail === 'string')
    .map((f) => ({
      screenshot: String(f.screenshot ?? 'screenshot.png'),
      severity: f.severity === 'critical' ? 'critical' : 'warning',
      category: VALID_CATS.has(f.category as VisualQaCategory) ? (f.category as VisualQaCategory) : 'visual_polish',
      title: String(f.title), detail: String(f.detail),
    }));
  const hasCrit = findings.some((f) => f.severity === 'critical');
  const passed = parsed.passed !== false && !hasCrit;
  const rawScore = Number(parsed.score);
  const score = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : passed ? Math.max(80, 100 - findings.length * 5) : Math.max(20, 60 - findings.filter((f) => f.severity === 'critical').length * 20);
  return { passed, score, summary: String(parsed.summary ?? ''), findings };
}

async function callVlm(target: VlmTarget, prompt: string, images: { name: string; base64: string; mimeType?: string }[]): Promise<string> {
  const sys = 'You are a strict Visual QA Engineer inspecting real browser/mobile screenshots. Respond ONLY with valid JSON.';
  if (target.provider === 'openai') {
    const content = [{ type: 'text', text: prompt }, ...images.flatMap((i) => [{ type: 'text', text: `Image label: ${i.name}` }, { type: 'image_url', image_url: { url: `data:${i.mimeType ?? 'image/png'};base64,${i.base64}`, detail: 'low' } }])];
    const res = await fetchWithRetry(`${(target.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${target.apiKey}` },
      body: JSON.stringify({ model: target.model, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: sys }, { role: 'user', content }] }),
    }, { maxRetries: 0, timeoutMs: 30_000, label: 'visual-qa-openai' });
    if (!res.ok) throw new Error(`Visual QA OpenAI HTTP ${res.status}: ${redactSecrets(await res.text())}`);
    return ((await res.json()) as { choices?: { message?: { content?: string } }[] }).choices?.[0]?.message?.content ?? '{}';
  }
  if (target.provider === 'anthropic') {
    const content = [{ type: 'text', text: prompt }, ...images.flatMap((i) => [{ type: 'text', text: `Image label: ${i.name}` }, { type: 'image', source: { type: 'base64', media_type: i.mimeType ?? 'image/png', data: i.base64 } }])];
    const res = await fetchWithRetry(`${(target.baseUrl ?? 'https://api.anthropic.com/v1').replace(/\/$/, '')}/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': target.apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: target.model, max_tokens: 2048, system: sys, messages: [{ role: 'user', content }] }),
    }, { maxRetries: 0, timeoutMs: 30_000, label: 'visual-qa-anthropic' });
    if (!res.ok) throw new Error(`Visual QA Anthropic HTTP ${res.status}: ${redactSecrets(await res.text())}`);
    return ((await res.json()) as { content?: { type: string; text?: string }[] }).content?.find((b) => b.type === 'text')?.text ?? '{}';
  }
  const parts = [{ text: prompt }, ...images.flatMap((i) => [{ text: `Image label: ${i.name}` }, { inlineData: { mimeType: i.mimeType ?? 'image/png', data: i.base64 } }])];
  const res = await fetchWithRetry(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(target.model)}:generateContent?key=${encodeURIComponent(target.apiKey)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json' } }),
  }, { maxRetries: 0, timeoutMs: 30_000, label: 'visual-qa-gemini' });
  if (!res.ok) throw new Error(`Visual QA Gemini HTTP ${res.status}: ${redactSecrets(await res.text())}`);
  return ((await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] }).candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
}

function collectScreenshots(workspacePath: string): string[] {
  const dir = path.join(workspacePath, '.pipeline');
  if (!fs.existsSync(dir)) return [];
  const all = fs.readdirSync(dir).filter((f) => f.endsWith('.png') && !f.startsWith('failure-') && !f.startsWith('design-prototype-'));
  const pref = ['miniprogram-device-screenshot.png', 'mobile-device-screenshot.png', 'web-desktop-screenshot.png', 'web-mobile-screenshot.png'].filter((p) => all.includes(p));
  return [...pref, ...all.sort().filter((f) => !pref.includes(f))].slice(0, 3);
}

async function refreshCleanFirstScreenPrototypeScreenshot(
  workspacePath: string,
  outPng: string,
  viewport: { width: number; height: number },
  isMobile: boolean
): Promise<boolean> {
  const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
  const browser = detectBrowserToolchain();
  if (!fs.existsSync(protoAbs) || !browser?.available || !browser.executablePath) return false;
  const enrichedHtml = prepareSandboxedPrototypeHtml(workspacePath, fs.readFileSync(protoAbs, 'utf8'), { includeStorageShim: true });
  const server = http.createServer((_req, res) => {
    const buf = Buffer.from(enrichedHtml, 'utf8');
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:; img-src 'self' data:",
      'content-length': String(buf.length),
    });
    res.end(buf);
  });
  try {
    await new Promise<void>((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', () => res()); });
    const addr = server.address();
    if (!addr || typeof addr === 'string') return false;
    fs.mkdirSync(path.dirname(outPng), { recursive: true });
    await withPlaywrightPage({ executablePath: browser.executablePath, viewport, deviceScaleFactor: isMobile ? 2 : 1, isMobile }, async (page) => {
      await page.goto(`http://127.0.0.1:${addr.port}/`, { waitUntil: 'load', timeout: 10_000 });
      await page.evaluate(WAIT_FOR_ASYNC_UI_SETTLE_JS).catch(() => {});
      await page.waitForTimeout(100);
      await page.screenshot({ path: outPng });
    });
    return inspectPngIntegrity(outPng).valid;
  } catch {
    return false;
  } finally {
    server.close();
  }
}

export async function runVisualQa(workspacePath: string): Promise<{ report: VisualQaReport | null; check: VerificationCheckItem | null }> {
  const shotNames = collectScreenshots(workspacePath);
  if (!shotNames.length) return { report: null, check: null };
  const t0 = performance.now(), pipeDir = path.join(workspacePath, '.pipeline');
  const findings: VisualQaFinding[] = [];
  const validImgs: { name: string; base64: string; width: number; height: number }[] = [];

  for (const name of shotNames) {
    const abs = path.join(pipeDir, name), info = inspectPngIntegrity(abs);
    if (!info.valid) findings.push({ screenshot: name, severity: 'critical', category: 'blank_screen', title: '截图文件损坏或渲染为空', detail: info.error ?? '无法读取有效 PNG 图像' });
    else validImgs.push({ name, base64: fs.readFileSync(abs).toString('base64'), width: info.width, height: info.height });
  }
  if (findings.length) {
    const report: VisualQaReport = { generatedAt: new Date().toISOString(), mode: 'deterministic_fallback', provider: 'png-integrity', passed: false, score: 20, summary: `检测到 ${findings.length} 张截图文件损坏或渲染尺寸为 0`, screenshotsInspected: shotNames, findings };
    return { report, check: { dimension: 'ui_contract', id: 'VISUAL_QA_INSPECTION', title: '多模态 AI 视觉 QA（截图完整性与排版检查）', passed: false, durationMs: Number((performance.now() - t0).toFixed(2)), detail: report.summary } };
  }

  const designSpec = loadDesignSpec(workspacePath);
  const protoPng = path.join(pipeDir, 'design-prototype-preview.png');
  const webDesktopPng = path.join(pipeDir, 'web-desktop-screenshot.png');
  if (
    designSpec?.mode !== 'preserve-existing' &&
    fs.existsSync(path.join(workspacePath, DESIGN_PROTOTYPE_REL)) &&
    fs.existsSync(webDesktopPng)
  ) {
    const prodInfo = inspectPngIntegrity(webDesktopPng);
    const protoInfo = fs.existsSync(protoPng) ? inspectPngIntegrity(protoPng) : null;
    const preDiff = protoInfo?.valid ? comparePrototypeToProductionPixels(protoPng, webDesktopPng) : null;
    if (
      prodInfo.valid &&
      (!protoInfo?.valid || protoInfo.width !== prodInfo.width || protoInfo.height !== prodInfo.height || (preDiff && preDiff.diffPercent > 38))
    ) {
      await refreshCleanFirstScreenPrototypeScreenshot(workspacePath, protoPng, { width: prodInfo.width, height: prodInfo.height }, false);
    }
  }
  const parity = auditPrototypeToProductionParity(workspacePath);
  const hasCritParity = parity.some((f) => f.severity === 'critical');
  const refAssets = listDesignReferences(workspacePath).slice(0, 2);
  const refImages: { name: string; base64: string; mimeType: string }[] = [];
  for (const r of refAssets) {
    try { const l = readDesignReferenceBuffer(workspacePath, r.filename); if (l) refImages.push({ name: `[DESIGN_REFERENCE] ${r.label} (${r.filename})`, base64: l.buffer.toString('base64'), mimeType: l.mimeType }); } catch { /* ignore */ }
  }
  const refNames = refAssets.map((r) => r.filename);
  const hasProtoShot = designSpec?.mode !== 'preserve-existing' && fs.existsSync(protoPng) && inspectPngIntegrity(protoPng).valid;
  if (hasProtoShot) {
    refImages.push({ name: '[APPROVED_DESIGN_PROTOTYPE] (.pipeline/design-prototype-preview.png)', base64: fs.readFileSync(protoPng).toString('base64'), mimeType: 'image/png' });
    refNames.push('design-prototype-preview.png');
  }

  const candidates = resolveVlmCandidates(workspacePath);
  if (!candidates.length) {
    const dims = validImgs.map((i) => `${i.name}(${i.width}×${i.height})`).join(', ');
    const passed = !hasCritParity;
    const summary = hasCritParity
      ? `设计稿与成品结构一致性校验失败：${parity.filter((f) => f.severity === 'critical').map((f) => f.title).join('；')}`
      : `已完成 ${validImgs.length} 张真实截图 PNG 完整性校验（${dims}）${refNames.length ? `；已挂载 ${refNames.length} 张设计稿待对比` : ''}；未配置视觉模型 API Key，已自动降级（配置 OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY 即可开启多模态 VLM 看图验收）`;
    const report: VisualQaReport = {
      generatedAt: new Date().toISOString(), mode: 'deterministic_fallback', provider: 'png-integrity-fallback',
      passed, score: hasCritParity ? 50 : parity.length ? 82 : 100, summary, screenshotsInspected: shotNames,
      designReferencesCompared: refNames.length ? refNames : undefined, findings: parity,
    };
    return { report, check: { dimension: 'ui_contract', id: 'VISUAL_QA_INSPECTION', title: '多模态 AI 视觉 QA（截图完整性与设计稿一致性检查）', passed, durationMs: Number((performance.now() - t0).toFixed(2)), detail: summary } };
  }

  const prdPath = path.join(pipeDir, '01-prd.md');
  const prdSnippet = fs.existsSync(prdPath) ? redactSecrets(fs.readFileSync(prdPath, 'utf8')).slice(0, 1200) : '(no PRD summary)';
  const prompt = [
    'Inspect these real screenshots captured during staging verification. Check strictly for: (1) blank/crash screens or stuck opacity:0 gaps; (2) broken/oversized typography or crushed CJK text; (3) layout overlap, floating badges covering underlying metrics/text, clipped card/badge edges inside overflow:hidden frames, misaligned double card borders, or occluded buttons; (4) missing primary UI controls/sections.',
    hasProtoShot ? `STRICT 1:1 FIDELITY: Compare ${shotNames[0]} against [APPROVED_DESIGN_PROTOTYPE] for nav items, brand, hero KPIs, palette, icons/sparklines, and section structure; flag major divergence as category="design_mismatch".` : '',
    refAssets.length ? (designSpec?.referenceKind === 'style-moodboard' ? 'Compare against [DESIGN_REFERENCE] style moodboards for cohesive palette/typography/spacing.' : 'Compare against [DESIGN_REFERENCE] exact mockups for layout hierarchy, palette, and sections.') : '',
    designSpec?.mode === 'preserve-existing' ? 'BROWNFIELD LEGACY PROJECT: Preserve existing style; focus only on real regressions.' : '',
    designSpec?.designNotes ? `Design Notes: ${redactSecrets(designSpec.designNotes).slice(0, 500)}` : '',
    'Respond ONLY with JSON: { "passed": boolean, "score": number (0-100), "summary": "string", "findings": [{ "screenshot": "filename.png", "severity": "critical"|"warning", "category": "blank_screen"|"layout_overlap"|"text_overflow"|"missing_ui"|"design_mismatch"|"visual_polish", "title": "string", "detail": "string" }] }.',
    `\nRequirement summary:\n${prdSnippet}`,
  ].filter(Boolean).join('\n');

  let active = candidates[0]!;
  try {
    const imgs = [...refImages, ...validImgs.map((i) => ({ name: i.name, base64: i.base64, mimeType: 'image/png' }))];
    let raw = '', lastErr: unknown = null;
    for (const c of candidates) {
      try { raw = await callVlm(c, prompt, imgs); active = c; lastErr = null; break; } catch (e) { lastErr = e; }
    }
    if (lastErr) throw lastErr;
    const parsed = parseVlmJson(raw);
    if (!parsed) throw new Error('VLM 返回了无法解析的非 JSON 响应');
    const merged = [...parity, ...parsed.findings];
    const finalPassed = parsed.passed && !hasCritParity;
    const finalScore = hasCritParity ? Math.min(parsed.score, 55) : parity.length ? Math.min(parsed.score, 85) : parsed.score;
    const summary = hasCritParity
      ? `设计稿与成品一致性校验未通过：${parity.filter((f) => f.severity === 'critical').map((f) => f.title).join('；')}`
      : parsed.summary || (finalPassed ? `VLM 多模态视觉验收通过（${finalScore}/100，检查 ${validImgs.length} 张真实截图）` : `VLM 多模态视觉验收发现严重缺陷（${merged.filter((f) => f.severity === 'critical').length} 项 Critical）`);
    const report: VisualQaReport = {
      generatedAt: new Date().toISOString(), mode: 'vlm', provider: `${active.provider}:${active.model}`,
      passed: finalPassed, score: finalScore, summary, screenshotsInspected: shotNames,
      designReferencesCompared: refNames.length ? refNames : undefined, findings: merged,
    };
    const crit = merged.filter((f) => f.severity === 'critical').map((f) => `[${f.screenshot} · ${f.category}] ${f.title}: ${f.detail}`).join('; ');
    return { report, check: { dimension: 'ui_contract', id: 'VISUAL_QA_INSPECTION', title: `多模态 AI 视觉 QA (${active.provider}:${active.model})`, passed: report.passed, durationMs: Number((performance.now() - t0).toFixed(2)), detail: report.passed ? summary : `${summary}${crit ? ` — ${crit}` : ''}` } };
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : String(err));
    const passed = !hasCritParity;
    const isAuthOrUnsupported = /HTTP\s+(?:400|401|403|404)|AuthenticationError|not\s+support|image_url/i.test(msg);
    const cleanReason = isAuthOrUnsupported
      ? '当前未配置可用的多模态视觉模型密钥，已自动切换为确定性 DOM 几何、令牌对比与 PNG 完整性校验'
      : `视觉模型接口暂不可用，已自动切换为确定性几何与 PNG 完整性校验（${msg.replace(/\s+/g, ' ').slice(0, 96)}）`;
    const summary = hasCritParity
      ? `设计稿与成品一致性校验失败：${parity.filter((f) => f.severity === 'critical').map((f) => f.title).join('；')}`
      : cleanReason;
    const report: VisualQaReport = {
      generatedAt: new Date().toISOString(), mode: 'deterministic_fallback', provider: `${active.provider}:fallback`,
      passed, score: hasCritParity ? 50 : parity.length ? 78 : 90, summary, screenshotsInspected: shotNames,
      designReferencesCompared: refNames.length ? refNames : undefined,
      findings: [...parity, { screenshot: shotNames[0]!, severity: 'warning', category: 'visual_polish', title: '已启用确定性视觉与几何兜底校验', detail: cleanReason }],
    };
    return { report, check: { dimension: 'ui_contract', id: 'VISUAL_QA_INSPECTION', title: '确定性视觉还原与 PNG 完整性校验', passed, durationMs: Number((performance.now() - t0).toFixed(2)), detail: summary } };
  }
}

export async function extractDesignVisualDnaWithVlm(workspacePath: string): Promise<string | null> {
  const candidates = resolveVlmCandidates(workspacePath);
  const refs = listDesignReferences(workspacePath).slice(0, 2);
  if (!candidates.length || !refs.length) return null;
  const images: { name: string; base64: string; mimeType: string }[] = [];
  for (const r of refs) {
    try { const l = readDesignReferenceBuffer(workspacePath, r.filename); if (l) images.push({ name: `${r.label} (${r.filename})`, base64: l.buffer.toString('base64'), mimeType: l.mimeType }); } catch { /* ignore */ }
  }
  if (!images.length) return null;
  const spec = loadDesignSpec(workspacePath);
  const prompt = `${spec?.referenceKind === 'style-moodboard' ? 'These images are STYLE MOODBOARDS.' : 'These images are EXACT DESIGN MOCKUPS.'}\nRespond ONLY with JSON: { "palette": "string", "typography": "string", "layout": "string", "craftDetails": "string", "motionCues": "string" }.`;
  for (const c of candidates) {
    try {
      const p = JSON.parse(stripFence(await callVlm(c, prompt, images))) as Record<string, string>;
      const lines = [
        p.palette && `- **提取色板**: ${p.palette}`, p.typography && `- **字体与层级**: ${p.typography}`,
        p.layout && `- **栅格与布局结构**: ${p.layout}`, p.craftDetails && `- **边框 / 阴影 / 留白工艺**: ${p.craftDetails}`,
        p.motionCues && `- **建议微动效气质**: ${p.motionCues}`,
      ].filter(Boolean);
      if (lines.length) return lines.join('\n');
    } catch { /* next */ }
  }
  return null;
}

function buildProtoDomAuditScript(formFactor: TerminalFormFactor, designCreativity = 50): string {
  const baseBounds = getTerminalTypographySpec(formFactor).auditBounds;
  const bounds =
    formFactor === 'web' && designCreativity >= 66
      ? { ...baseBounds, h1MaxPx: 104 }
      : isMobileLikeTerminal(formFactor) && designCreativity >= 66
        ? { ...baseBounds, h1MaxPx: Math.max(baseBounds.h1MaxPx, 32) }
        : baseBounds;
  return `(async () => {
  const bounds = ${JSON.stringify(bounds)};
  const formFactor = ${JSON.stringify(formFactor)};
  const lv = [], iv = []; let verified = 0;
  const push = (arr, m) => { if (m && !arr.includes(m) && arr.length < 10) arr.push(m); };
  const rgba = (s) => { const m = String(s || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/); return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : null; };
  const vis = (el) => { if (!el || el.hidden || el.closest('[hidden]')) return false; const st = getComputedStyle(el); if (st.display === 'none' || st.visibility === 'hidden') return false; const r = el.getBoundingClientRect(); return r.width > 4 && r.height > 4; };
  const over = (f, b) => [0,1,2].map((i) => Math.round(f[i]*f[3] + b[i]*(1-f[3]))).concat([1]);
  const lum = (rgb) => { const c = rgb.slice(0,3).map((v) => { const s = v/255; return s <= 0.03928 ? s/12.92 : ((s+0.055)/1.055)**2.4; }); return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2]; };
  const gradBg = (img) => {
    if (!img || !/gradient\\(/i.test(img)) return null;
    const stops = [];
    const re = /rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,/\\s]+([\\d.]+))?\\s*\\)/gi;
    let m;
    while ((m = re.exec(img))) {
      const a = m[4] === undefined ? 1 : Number(m[4]);
      if (a > 0.05) stops.push([Number(m[1]), Number(m[2]), Number(m[3]), a]);
      if (stops.length >= 2) break;
    }
    if (!stops.length) return null;
    if (stops.length === 1) return stops[0];
    return [Math.round((stops[0][0]+stops[1][0])/2), Math.round((stops[0][1]+stops[1][1])/2), Math.round((stops[0][2]+stops[1][2])/2), Math.max(stops[0][3], stops[1][3])];
  };
  const bgOf = (el) => { const ch = []; let cur = el; while (cur && cur.nodeType === 1) { const st = getComputedStyle(cur); const c = rgba(st.backgroundColor); if (c && c[3] > 0.01) ch.push(c); else { const g = gradBg(st.backgroundImage); if (g && g[3] > 0.01) ch.push(g); } cur = cur.parentElement; } let base = [255,255,255,1]; for (let i = ch.length-1; i >= 0; i--) base = over(ch[i], base); return base; };
  const contrastInfo = (el) => { const bg = bgOf(el), fg0 = rgba(getComputedStyle(el).color) || [0,0,0,1], fg = fg0[3]<1 ? over(fg0,bg) : fg0; const l1 = lum(fg), l2 = lum(bg); return { ratio: (Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05), fg, bg }; };

  const docH = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
  if (docH > 900) {
    window.scrollTo(0, Math.min(380, Math.floor(docH * 0.35))); window.dispatchEvent(new Event('scroll'));
    await new Promise((r) => setTimeout(r, 70));
    for (const msg of ${SCROLLED_HEADER_AND_PROGRESS_AUDIT_JS}) push(lv, msg);
  }
  const step = Math.max(420, Math.floor((window.innerHeight || 840) * 0.72));
  for (let y = step; y < docH; y += step) { window.scrollTo(0, y); window.dispatchEvent(new Event('scroll')); await new Promise((r) => setTimeout(r, 55)); }
  window.scrollTo(0, docH); window.dispatchEvent(new Event('scroll')); await new Promise((r) => setTimeout(r, 55));
  window.scrollTo(0, 0); window.dispatchEvent(new Event('scroll')); await new Promise((r) => setTimeout(r, 45));
  for (const a of (document.getAnimations?.() || [])) { const it = a.effect?.getComputedTiming?.()?.iterations ?? a.effect?.getTiming?.()?.iterations; if (it && it !== Infinity) try { a.finish?.(); } catch {} }

  // Card padding, section spacing, SVG overflow, control overflow, blank icons
  const cardSel = 'article, .card, .bento-card, [class*="bento"]';
  for (const card of Array.from(document.querySelectorAll(cardSel)).filter((c) => {
    if (!vis(c) || c.matches('.bento-grid,.stage-card,.table-card,.hero-stage,.faq-item')) return false;
    const st = getComputedStyle(c); if (st.position === 'fixed' || st.position === 'absolute') return false;
    const r = c.getBoundingClientRect(); if (r.width < 160 || r.height < 90 || c.children.length < 2) return false;
    if (c.firstElementChild?.matches('canvas,img,video,table,.table-scroll')) return false;
    return Math.max(parseFloat(st.borderTopWidth)||0, parseFloat(st.borderLeftWidth)||0) >= 0.5 || (rgba(st.backgroundColor)?.[3] ?? 0) >= 0.25;
  }).slice(0, 20)) {
    const cr = card.getBoundingClientRect();
    const hit = Array.from(card.querySelectorAll('h2,h3,h4,p')).find((n) => {
      if (!vis(n) || n.closest(cardSel) !== card || !(n.textContent || '').trim()) return false;
      const nst = getComputedStyle(n); if (nst.position === 'absolute' || nst.position === 'fixed') return false;
      const nr = n.getBoundingClientRect(); return Math.min(nr.left-cr.left, cr.right-nr.right, nr.top-cr.top) < 12;
    });
    if (hit) { push(lv, \`卡片容器缺少内边距导致内容贴边挤压 ("\${(hit.textContent||'').trim().slice(0,16)}" 距边框 < 12px)\`); break; }
  }
  const secs = Array.from(document.querySelectorAll('main > section, body > section')).filter(vis);
  for (let i = 0; i < secs.length - 1; i++) {
    const a = secs[i], b = secs[i+1], gap = b.getBoundingClientRect().top - a.getBoundingClientRect().bottom + (parseFloat(getComputedStyle(a).paddingBottom)||0) + (parseFloat(getComputedStyle(b).paddingTop)||0);
    if (gap < 32 && a.getBoundingClientRect().height >= 120 && b.getBoundingClientRect().height >= 120) {
      push(lv, \`相邻内容区块缺少垂直间距 (section#\${a.id || i+1} 与下一区块总间距仅 \${Math.round(gap)}px < 32px)\`); break;
    }
  }
  for (const svg of Array.from(document.querySelectorAll('svg')).filter(vis).slice(0, 16)) {
    const sr = svg.getBoundingClientRect(); if (sr.width < 48 || sr.height < 48) continue;
    const vb = svg.viewBox?.baseVal;
    const rings = Array.from(svg.querySelectorAll('circle')).filter((c) => (getComputedStyle(c).fill === 'none' || c.getAttribute('fill') === 'none') && parseFloat(c.getAttribute('r')||'0') >= 20)
      .map((c) => ({ cx: parseFloat(c.getAttribute('cx')||'0'), cy: parseFloat(c.getAttribute('cy')||'0'), r: parseFloat(c.getAttribute('r')||'0'), sw: parseFloat(c.getAttribute('stroke-width')||getComputedStyle(c).strokeWidth||'2')||2 })).sort((a,b)=>a.r-b.r);
    for (const t of Array.from(svg.querySelectorAll('text'))) {
      const lbl = (t.textContent||'').trim(); if (!lbl) continue;
      let bb; try { bb = t.getBBox(); } catch { continue; }
      if (!bb || bb.width <= 0) continue;
      if (vb && vb.width > 0 && bb.width > vb.width + 4) push(lv, \`SVG 图表文字 "\${lbl.slice(0,22)}" 超出 viewBox 画布边界\`);
      const rg = rings.find((r) => Math.hypot(bb.x+bb.width/2-r.cx, bb.y+bb.height/2-r.cy) < r.r*0.82);
      if (rg) { const ri = rg.r - rg.sw/2, dy = Math.abs(bb.y+bb.height/2-rg.cy); if (dy < ri && bb.width > 2*Math.sqrt(Math.max(0, ri*ri-dy*dy))-2) push(lv, \`SVG 环形图内文字 "\${lbl.slice(0,22)}" 超出圆环内径边界穿模\`); }
    }
  }
  for (const el of Array.from(document.querySelectorAll('button, .kpi, .metric, [class*="badge"], [class*="pill"]')).filter(vis).slice(0, 30)) {
    if (el.clientWidth > 20 && el.scrollWidth > el.clientWidth + 6) { push(lv, \`控件/指标卡文字超出容器宽度 ("\${(el.textContent||'').trim().slice(0,18)}")\`); break; }
  }
  for (const box of Array.from(document.querySelectorAll('.icon-box, [class*="icon-box"]')).filter(vis).slice(0, 16)) {
    if (!(box.textContent||'').trim() && !Array.from(box.querySelectorAll('svg,img,canvas')).some((g) => { const r = g.getBoundingClientRect(); return r.width >= 6 && r.height >= 6; })) {
      push(lv, '检测到空白图标容器 (.icon-box 内部无有效渲染的 SVG 图标)'); break;
    }
  }
  // Canvas occlusion, mask-image on content containers, sticky+margin-top gap
  for (const btn of Array.from(document.querySelectorAll('button, a[class*="btn"]')).filter(vis).slice(0, 8)) {
    const r = btn.getBoundingClientRect(); if (r.top < 0 || r.bottom > window.innerHeight) continue;
    const hit = document.elementFromPoint(Math.round(r.left+r.width/2), Math.round(r.top+r.height/2));
    if (hit && hit.tagName === 'CANVAS') { push(lv, '3D/动效 <canvas> 遮罩在按钮上方拦截了点击事件'); break; }
  }
  const h1 = document.querySelector('h1');
  let h1Fs = 0;
  if (h1 && vis(h1)) {
    const r = h1.getBoundingClientRect();
    if (r.top >= 0 && r.bottom <= window.innerHeight) {
      const hit = document.elementFromPoint(Math.round(r.left+r.width/2), Math.round(r.top+r.height/2));
      if (hit && hit.tagName === 'CANVAS') push(lv, '3D/特效 <canvas> 直接遮罩在首屏 H1 主标题上方');
    }
    const st = getComputedStyle(h1), fs = parseFloat(st.fontSize)||0, lh = parseFloat(st.lineHeight)||fs*1.2;
    h1Fs = fs;
    if (fs > bounds.h1MaxPx || fs < bounds.h1MinPx) {
      push(lv, \`终端字号失配 (\${formFactor} 主标题 H1 实测 \${fs.toFixed(1)}px，该终端规范区间为 \${bounds.h1MinPx}px~\${bounds.h1MaxPx}px，请使用 var(--ff-text-h1) 适配当前终端)\`);
    }
    if (/[\\u4e00-\\u9fff]/.test(h1.textContent||'') && fs >= 28 && r.height > fs*1.8 && lh/fs < 1.08) {
      push(lv, \`中文主标题 H1 行高过紧（line-height/font-size=\${(lh/fs).toFixed(2)}）\`);
    }
  }
  if (h1Fs > 0) {
    let maxH2 = 0;
    for (const h2 of Array.from(document.querySelectorAll('h2')).filter(vis).slice(0, 6)) {
      const px = parseFloat(getComputedStyle(h2).fontSize) || 0;
      if (px > maxH2) maxH2 = px;
    }
    if (maxH2 > h1Fs + 1) {
      push(lv, \`标题字阶倒挂 (H2 \${maxH2.toFixed(1)}px 大于 H1 \${h1Fs.toFixed(1)}px)\`);
    }
  }
  if (bounds.inputMinPx >= 16) {
    for (const inp of Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]), textarea')).filter(vis).slice(0, 8)) {
      const inpFs = parseFloat(getComputedStyle(inp).fontSize) || 0;
      if (inpFs > 0 && inpFs < 15.5) {
        push(lv, \`移动端/小程序输入框字号过小 (\${inpFs.toFixed(1)}px < 16px)，在 iOS 真机 WebKit 点击聚焦时会触发页面强制放大抖动，请设置 font-size >= 16px (var(--ff-text-input))\`);
        break;
      }
    }
  }
  for (const c of Array.from(document.querySelectorAll('body, main, section')).slice(0, 12)) {
    const st = getComputedStyle(c);
    if ((st.maskImage && st.maskImage !== 'none') || (st.webkitMaskImage && st.webkitMaskImage !== 'none')) {
      push(lv, \`内容容器 <\${c.tagName.toLowerCase()}> 上直接设置了 mask-image 渐变遮罩，会导致页面中下部内容不可见\`); break;
    }
  }
  const stickyHdr = Array.from(document.querySelectorAll('header, nav')).find((el) => vis(el) && getComputedStyle(el).position === 'sticky' && el.getBoundingClientRect().top <= 12);
  if (stickyHdr) {
    const nextEl = stickyHdr.nextElementSibling;
    if (nextEl && (parseFloat(getComputedStyle(nextEl).marginTop)||0) >= 48) {
      push(lv, \`顶部导航栏为 position: sticky，但紧邻下方区块又设置了 margin-top: \${Math.round(parseFloat(getComputedStyle(nextEl).marginTop))}px 造成黑带断层\`);
    }
  }
  // Stuck opacity:0, empty dynamic mounts, contrast, 3D stage rules
  const stuck = Array.from(document.querySelectorAll('main section, main article, [data-ff-reveal]')).filter((el) => {
    if (!el || el.hidden || el.closest('[hidden]')) return false;
    const st = getComputedStyle(el); if (st.display === 'none' || st.position === 'fixed') return false;
    const r = el.getBoundingClientRect(); return r.width >= 120 && r.height >= 60 && parseFloat(st.opacity || '1') < 0.1;
  });
  if (stuck.length) push(lv, \`页面存在 \${stuck.length} 个核心内容区块/卡片在滚动后仍处于 opacity:0 透明隐身状态\`);
  const emptyMounts = Array.from(document.querySelectorAll('[id]')).filter((el) => /(?:list|grid|table|tbody|body|feed|rows|cards|container|root)$/i.test(el.id) && el.children.length === 0 && !(el.textContent||'').trim() && el.tagName !== 'INPUT' && el.tagName !== 'CANVAS').map((e) => '#' + e.id);
  if (emptyMounts.length >= 2) push(lv, \`页面存在 \${emptyMounts.length} 个核心动态内容挂载容器为空 (\${emptyMounts.slice(0,3).join(', ')})\`);
  let contrastCount = 0;
  for (const btn of Array.from(document.querySelectorAll('button, a[class*="btn"], [role="button"]')).filter(vis).slice(0, 24)) {
    if (contrastCount >= 2) break;
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
    const txt = (btn.textContent||'').trim();
    if (txt.length < 2) continue;
    const ci = contrastInfo(btn);
    if (ci.ratio < 3.0) {
      contrastCount++;
      push(lv, \`控件 "\${txt.slice(0,16)}" 文字与背景实测对比度仅 \${ci.ratio.toFixed(2)}:1（前景 rgb(\${ci.fg[0]},\${ci.fg[1]},\${ci.fg[2]}) / 背景 rgb(\${ci.bg[0]},\${ci.bg[1]},\${ci.bg[2]})）\`);
    }
  }
  if (contrastCount < 2) {
    for (const el of Array.from(document.querySelectorAll('h1, h2, h3, h4, p, label, td, th, dt, dd, span, a, [class*="pill"], [class*="badge"], [class*="tag"]')).filter(vis).slice(0, 60)) {
      if (contrastCount >= 2) break;
      if (el.closest('[aria-hidden="true"], .watermark, .footer-wordmark, .bg-word, [disabled]')) continue;
      const st = getComputedStyle(el);
      if (st.pointerEvents === 'none' || parseFloat(st.opacity || '1') < 0.2) continue;
      const directTxt = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => (n.textContent || '').trim()).join(' ').trim();
      if (directTxt.length < 2) continue;
      const fs = parseFloat(st.fontSize) || 14;
      const fw = parseInt(st.fontWeight, 10) || 400;
      const isLarge = fs >= 18 || (fs >= 14 && fw >= 700);
      const minRatio = isLarge ? 3.0 : 3.2;
      const ci = contrastInfo(el);
      if (ci.ratio < minRatio) {
        contrastCount++;
        push(lv, \`文字 "\${directTxt.slice(0,16)}" 与背景实测对比度仅 \${ci.ratio.toFixed(2)}:1（前景 rgb(\${ci.fg[0]},\${ci.fg[1]},\${ci.fg[2]}) / 背景 rgb(\${ci.bg[0]},\${ci.bg[1]},\${ci.bg[2]})），存在浅底浅字或深底深字不可读问题\`);
      }
    }
  }
  const stages = Array.from(document.querySelectorAll('canvas[data-ff-webgl], canvas[data-ff-globe]')).filter(vis);
  if (stages.length > 1) push(lv, \`页面同时挂载了 \${stages.length} 个 3D/WebGL 画布，动效堆砌浮于表面（单页最多保留 1 个）\`);
  for (const st of stages) {
    if (!st.dataset.ffRenderer && (st.width || 0) < 32) push(iv, \`3D/WebGL 画布 (\${st.getAttribute('data-ff-webgl') || 'globe'}) 未完成渲染挂载\`);
    else verified++;
    if (st.closest('[data-ff-beam]')) push(lv, '3D 舞台外层叠加了旋转激光边框 [data-ff-beam]，动效浮于表面且喧宾夺主');
  }
  if (document.querySelector('[data-ff-reveal],[data-ff-stagger-group],[data-ff-ticker],[data-ff-spotlight]') && !document.documentElement.classList.contains('ff-motion-ready')) {
    push(iv, '页面声明了 data-ff-* 动效属性，但 ForgeFlow Motion Kit 未成功启动');
  }
  const tables = Array.from(document.querySelectorAll('table tbody')).filter(vis);
  if (tables.length && tables.every((tb) => tb.querySelectorAll('tr').length === 0)) push(iv, 'Mock 数据表格初始渲染为 0 行空白');
  const tickers = Array.from(document.querySelectorAll('[data-ff-ticker]')).filter(vis);
  if (tickers.length >= 3 && tickers.every((el) => /^[^0-9]*0(?:\\.0+)?[^0-9]*$/.test((el.textContent||'').trim()))) push(iv, '页面 KPI 数字指标全部停留在 0');

  // Exercise live mock interactions (tabs, FAQ, search, modal/buttons)
  const snapDom = () => (document.body.innerText || '').length + '|' + document.querySelectorAll('[aria-selected="true"],[aria-expanded="true"],.active,.open,[open]').length;
  for (const el of Array.from(document.querySelectorAll('[role="tab"], [data-tab], summary, [aria-expanded], [data-ff-modal-open], button:not([disabled])')).filter(vis).slice(0, 6)) {
    const before = snapDom();
    try { el.click(); await new Promise((r) => setTimeout(r, 40)); } catch {}
    if (snapDom() !== before) verified++;
  }
  const searchIn = Array.from(document.querySelectorAll('input[type="search"], input[type="text"]')).find(vis);
  if (searchIn) {
    const prev = searchIn.value; searchIn.value = 'test'; searchIn.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 40)); searchIn.value = prev; searchIn.dispatchEvent(new Event('input', { bubbles: true }));
    verified++;
  }
  return { layoutViolations: lv, interactionViolations: iv, verifiedInteractions: verified };
})()`;
}

export async function auditInteractiveDesignPrototype(
  workspacePath: string,
  options?: { skipBrowser?: boolean; terminalFormFactor?: TerminalFormFactor; requirement?: string; designCreativity?: number }
): Promise<InteractivePrototypeAuditResult> {
  const protoAbs = path.join(workspacePath, DESIGN_PROTOTYPE_REL);
  if (!fs.existsSync(protoAbs)) {
    return { passed: false, screenshotCaptured: false, staticViolations: ['未找到 .pipeline/design-prototype.html 设计稿文件'], layoutViolations: [], interactionViolations: [], verifiedInteractions: 0 };
  }
  const formFactor = options?.terminalFormFactor ?? inferTerminalFormFactor({
    requirement: options?.requirement || (fs.existsSync(path.join(workspacePath, '.pipeline/01-prd.md')) ? fs.readFileSync(path.join(workspacePath, '.pipeline/01-prd.md'), 'utf8').slice(0, 1200) : ''),
  });
  const isMobile = isMobileLikeTerminal(formFactor);
  const rawHtml = fs.readFileSync(protoAbs, 'utf8');
  const tokensAbs = path.join(workspacePath, DESIGN_TOKENS_CSS_REL);
  const staticViolations = [...inspectPrototypeStaticIntegrity(rawHtml, fs.existsSync(tokensAbs) ? fs.readFileSync(tokensAbs, 'utf8') : null, { designCreativity: options?.designCreativity, isMobile, formFactor }).violations];
  const browser = options?.skipBrowser ? null : detectBrowserToolchain();
  if (!browser?.available || !browser.executablePath) {
    return { passed: staticViolations.length === 0, screenshotCaptured: false, staticViolations, layoutViolations: [], interactionViolations: [], verifiedInteractions: 0 };
  }

  const enrichedHtml = prepareSandboxedPrototypeHtml(workspacePath, rawHtml, { includeStorageShim: true, designCreativity: options?.designCreativity });
  const outPng = path.join(workspacePath, '.pipeline', 'design-prototype-preview.png');
  fs.mkdirSync(path.dirname(outPng), { recursive: true });
  const primaryVp = isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 };

  const layoutViolations: string[] = [];
  const interactionViolations: string[] = [];
  let verifiedInteractions = 0;
  let screenshotCaptured = false;

  const server = http.createServer((_req, res) => {
    const buf = Buffer.from(enrichedHtml, 'utf8');
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:; img-src 'self' data:",
      'content-length': String(buf.length),
    });
    res.end(buf);
  });

  try {
    await new Promise<void>((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', () => res()); });
    const addr = server.address();
    if (!addr || typeof addr === 'string') return { passed: staticViolations.length === 0, screenshotCaptured: false, staticViolations, layoutViolations, interactionViolations, verifiedInteractions: 0 };

    await withPlaywrightPage({ executablePath: browser.executablePath, viewport: primaryVp, deviceScaleFactor: isMobile ? 2 : 1, isMobile }, async (page) => {
      const consoleErrs: string[] = [], pageErrs: string[] = [];
      page.on('console', (m) => { if (m.type() === 'error' && m.args().length > 0) consoleErrs.push(m.text()); });
      page.on('pageerror', (e) => pageErrs.push(e.message || String(e)));

      await page.goto(`http://127.0.0.1:${addr.port}/`, { waitUntil: 'load', timeout: 10_000 });
      await page.evaluate(WAIT_FOR_ASYNC_UI_SETTLE_JS).catch(() => {});
      await page.waitForTimeout(100);
      await page.screenshot({ path: outPng });
      screenshotCaptured = inspectPngIntegrity(outPng).valid;

      const res = await page.evaluate(buildProtoDomAuditScript(formFactor, options?.designCreativity)) as { layoutViolations: string[]; interactionViolations: string[]; verifiedInteractions: number };
      const geoIssues = await page.evaluate(OVERLAP_AND_CLIP_AUDIT_JS) as string[];
      layoutViolations.push(...res.layoutViolations, ...geoIssues);
      interactionViolations.push(...res.interactionViolations);
      verifiedInteractions = res.verifiedInteractions;
      if (consoleErrs.length) interactionViolations.push(`原型 console.error: ${consoleErrs[0]}`);
      if (pageErrs.length) interactionViolations.push(`原型脚本未捕获异常: ${pageErrs[0]}`);

      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(80);
      const mob = await page.evaluate('({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })') as { sw: number; iw: number };
      if (mob.sw > mob.iw + 4) layoutViolations.push(`390px 移动视口存在横向溢出截断 (scrollWidth=${mob.sw}px > ${mob.iw}px)`);
      if (isMobile) {
        const checkCap = formFactor === 'miniprogram';
        const effectiveReq = options?.requirement || (fs.existsSync(path.join(workspacePath, '.pipeline/01-prd.md')) ? fs.readFileSync(path.join(workspacePath, '.pipeline/01-prd.md'), 'utf8').slice(0, 2000) : '');
        const allowLoginGate = allowsMandatoryLoginGate(effectiveReq);
        const mobShellIssues = await page.evaluate(`(() => {
          const out = [];
          const vis = (el) => {
            if (!el || el.hidden || el.closest('[hidden]')) return false;
            const st = getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden') return false;
            const r = el.getBoundingClientRect();
            return r.width > 4 && r.height > 4;
          };
          const hdrLinks = Array.from(document.querySelectorAll('header nav a, header nav button')).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          });
          if (hdrLinks.length >= 4) out.push('移动端/小程序设计稿禁止渲染桌面端多链接横排顶栏 (' + hdrLinks.length + ' 项)，请改为底部 TabBar');
          if (${JSON.stringify(checkCap)}) {
            const cap = { left: 291, top: 48, right: 378, bottom: 80 };
            for (const el of Array.from(document.querySelectorAll('header a, header button, nav a, nav button'))) {
              const r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0 && !(r.right <= cap.left || r.left >= cap.right || r.bottom <= cap.top || r.top >= cap.bottom)) {
                out.push('顶栏控件 "' + ((el.textContent || '').trim().slice(0, 14) || el.tagName) + '" 与微信 87×32px 胶囊区重叠遮挡');
                break;
              }
            }
          }
          if (!${JSON.stringify(allowLoginGate)}) {
            const pwdInputs = Array.from(document.querySelectorAll('input[type="password"]')).filter(vis);
            if (pwdInputs.length > 0) {
              const contentItems = Array.from(document.querySelectorAll('article, [role="tab"], .tab-btn, .kpi, .row-card, .card, .bento-card')).filter((el) => {
                if (!vis(el)) return false;
                return !el.querySelector('input[type="password"]');
              });
              if (contentItems.length < 2) {
                out.push('首屏存在强制密码登录墙（可见业务内容项 < 2），违反微信 5.17 / App Store 5.1.1 游客先浏览原则');
              }
            }
          }
          for (const cb of Array.from(document.querySelectorAll('input[type="checkbox"]'))) {
            const ctx = [
              cb.id || '',
              cb.name || '',
              cb.getAttribute('aria-label') || '',
              cb.closest('label')?.textContent || '',
              cb.parentElement?.textContent || '',
            ].join(' ');
            if (/(privacy|terms|agreement|consent|隐私|协议|条款)/i.test(ctx) && (cb.checked || cb.hasAttribute('checked'))) {
              out.push('隐私政策/用户协议勾选框默认处于已勾选状态，违反工信部与商店合规要求');
              break;
            }
          }
          return out;
        })()`) as string[];
        layoutViolations.push(...mobShellIssues);
      }

      await page.setViewportSize(primaryVp);
      await page.waitForTimeout(60);
      if (!screenshotCaptured) {
        await page.screenshot({ path: outPng });
        screenshotCaptured = inspectPngIntegrity(outPng).valid;
      }
      if (screenshotCaptured) {
        const allowInverted = /黑白交替|黑白碰撞|黑白对比|局部深色|inverted\s*band|alternating\s*dark/i.test(options?.requirement ?? '');
        try {
          const pv = (await page.evaluate(buildSectionPolarityAndCanvasAuditJs({ allowInvertedSections: allowInverted }))) as {
            issues?: string[];
          };
          if (Array.isArray(pv?.issues)) {
            for (const msg of pv.issues) {
              if (!layoutViolations.includes(msg)) layoutViolations.push(msg);
            }
          }
        } catch { /* non-fatal */ }
        const pxAudit = auditRenderedPixelColorHarmony(outPng, {
          creativity: options?.designCreativity,
          hasReferenceImages: listDesignReferences(workspacePath).length > 0,
        });
        if (!pxAudit.passed && pxAudit.violation) layoutViolations.push(pxAudit.violation);
        const scrollInfo = (await page.evaluate('({ sh: document.documentElement.scrollHeight, ih: window.innerHeight })')) as { sh: number; ih: number };
        if (scrollInfo.sh > scrollInfo.ih * 1.35) {
          const midY = Math.round((scrollInfo.sh - scrollInfo.ih) * 0.45);
          await page.evaluate(`window.scrollTo(0, ${midY})`);
          await page.waitForTimeout(180);
          await page.screenshot({ path: path.join(workspacePath, '.pipeline', 'design-prototype-midscroll.png') });
          if (scrollInfo.sh > scrollInfo.ih * 1.8) {
            const lowY = Math.round((scrollInfo.sh - scrollInfo.ih) * 0.82);
            await page.evaluate(`window.scrollTo(0, ${lowY})`);
            await page.waitForTimeout(180);
            await page.screenshot({ path: path.join(workspacePath, '.pipeline', 'design-prototype-lowscroll.png') });
          }
          await page.evaluate('window.scrollTo(0, 0)');
        }
        const stateAudit = await captureInteractiveStateAudit(page, workspacePath, { captureScreenshot: true });
        verifiedInteractions += stateAudit.stateTransitionsVerified;
        for (const sv of stateAudit.stateViolations) {
          if (!layoutViolations.includes(sv)) layoutViolations.push(sv);
        }
      }
      try {
        const domLock = await page.evaluate(CAPTURE_PROTOTYPE_DOM_LOCK_JS) as PrototypeDomLock;
        if (domLock && Array.isArray(domLock.sectionIds)) savePrototypeDomLock(workspacePath, domLock);
      } catch { /* non-fatal */ }
    });
  } catch (err) {
    interactionViolations.push(`原型无头浏览器实测异常：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    server.close();
  }

  return {
    passed: !staticViolations.length && !layoutViolations.length && !interactionViolations.length,
    screenshotCaptured, staticViolations, layoutViolations, interactionViolations, verifiedInteractions,
  };
}

export async function captureAndCritiqueDesignPrototype(workspacePath: string, requirement: string, opts?: { terminalFormFactor?: TerminalFormFactor; designCreativity?: number }): Promise<PrototypeVisualCritiqueResult | null> {
  if (!fs.existsSync(path.join(workspacePath, DESIGN_PROTOTYPE_REL))) return null;
  const vqaDisabled = process.env.FORGEFLOW_VISUAL_QA === 'false';
  const formFactor = opts?.terminalFormFactor ?? inferTerminalFormFactor({ requirement });
  const isMobile = isMobileLikeTerminal(formFactor);
  const det = await auditInteractiveDesignPrototype(workspacePath, { skipBrowser: vqaDisabled, requirement, terminalFormFactor: formFactor, designCreativity: opts?.designCreativity });
  const detViolations = [...det.staticViolations, ...det.layoutViolations, ...det.interactionViolations];
  if (vqaDisabled && !detViolations.length) return null;

  const outPng = path.join(workspacePath, '.pipeline', 'design-prototype-preview.png');
  const midPng = path.join(workspacePath, '.pipeline', 'design-prototype-midscroll.png');
  const lowPng = path.join(workspacePath, '.pipeline', 'design-prototype-lowscroll.png');
  const statePng = path.join(workspacePath, '.pipeline', 'design-prototype-state-1.png');
  const candidates = vqaDisabled ? [] : resolveVlmCandidates(workspacePath);
  let vlmResult: PrototypeVisualCritiqueResult | null = null;

  if (det.screenshotCaptured && candidates.length && fs.existsSync(outPng)) {
    const refShot = path.join(workspacePath, '.pipeline', 'reference-url-desktop.png');
    const images = [{ name: 'design-prototype-preview.png', base64: fs.readFileSync(outPng).toString('base64'), mimeType: 'image/png' }];
    if (fs.existsSync(midPng)) images.push({ name: 'design-prototype-midscroll.png', base64: fs.readFileSync(midPng).toString('base64'), mimeType: 'image/png' });
    if (fs.existsSync(lowPng)) images.push({ name: 'design-prototype-lowscroll.png', base64: fs.readFileSync(lowPng).toString('base64'), mimeType: 'image/png' });
    if (fs.existsSync(statePng)) images.push({ name: 'design-prototype-state-1.png', base64: fs.readFileSync(statePng).toString('base64'), mimeType: 'image/png' });
    if (fs.existsSync(refShot)) images.push({ name: 'reference-url-desktop.png', base64: fs.readFileSync(refShot).toString('base64'), mimeType: 'image/png' });
    const creativity = opts?.designCreativity ?? 50;
    const prompt = [
      `You are a Principal Creative Art Director reviewing an S2 ${isMobile ? (formFactor === 'miniprogram' ? '390×844 WeChat Mini-Program' : '390×844 Mobile App') : formFactor === 'desktop' ? 'Native Desktop Client (Electron/Tauri)' : 'UI'} prototype screenshot before client handoff (Design Creativity=${creativity}/100).`,
      fs.existsSync(midPng) ? 'Review top (hero), mid-scroll, and lower-scroll frames together — penalize abrupt unrequested dark/light polarity breaks, muddy flat tables, or repetitive template cards.' : '',
      fs.existsSync(statePng) ? '`design-prototype-state-1.png` captures the post-interaction state (tab/drawer/modal click) — flag broken state transitions or layout jumps.' : '',
      isMobile
        ? `Judge STRICTLY as a ${formFactor === 'miniprogram' ? 'mini-program (3-step short task path, ZERO PC-grade dense multi-column forms, WeChat capsule clearance >=104px, viewport-anchored bottom TabBar flush at bottom, >=44px touch targets)' : 'mobile App (compact mobile header, bottom thumb hot-zone, Bottom Sheet drawers, viewport-anchored bottom TabBar flush at bottom, >=44px touch targets, ZERO desktop top navbar)'}.`
        : formFactor === 'desktop'
          ? 'Judge STRICTLY as a native desktop client (Linear / Raycast caliber): expect immersive titlebar, multi-pane 1px hairline layout, dense 13–14px body text, visible keyboard shortcuts / ⌘K affordance. Heavily penalize oversized marketing Hero text, wasted whitespace, or wrapped-webpage feel.'
          : '',
      fs.existsSync(refShot) ? 'Compare directly against `reference-url-desktop.png` benchmark on polarity, accent, nav bar, Hero split, and visual craft.' : '',
      'DUAL-GATE BLIND REVIEW (both gates required):',
      '  - Gate 1 (Aesthetic Craft): zero AI template smell, clean OKLCH neutral polarity, balanced whitespace/hierarchy, memorable 20% signature detail.',
      '  - Gate 2 (Requirement Fit — 3-Second Rule): Can a first-time user tell what this product does within 3 seconds? Is the primary action CTA immediately visible above the fold (never pushed out by 3D/hero art)? Is text over any background image clearly readable via a scrim? Are workbench tables/forms free of distracting animations?',
      creativity >= 85
        ? 'UNBOUNDED creativity (85-100): demand BOTH unmistakable originality AND gallery-grade surface lighting/contrast. Pass threshold: aestheticScore>=86 AND min(originality,surfaceAndLighting,typographyAndRhythm,requirementFit,firstScreenClarity)>=78.'
        : creativity >= 66
          ? 'High creativity requested: reward bold original visual metaphors, crisp true-3D/scroll choreography, and unified polarity contrast while penalizing generic SaaS templates, muddy colors, or weak requirement fit.'
          : 'Evaluate taste/restraint (4-tier unified polarity surfaces, zero AI slop), purposeful choreography/3D integration, balanced typography, requirement clarity, and zero layout/padding/clipping/overlap defects.',
      `Product Requirement: ${redactSecrets(requirement).slice(0, 600)}`,
      'Respond ONLY with JSON: { "aestheticScore": number (0-100), "dimensions": { "originality": number, "surfaceAndLighting": number, "typographyAndRhythm": number, "spatial3dIntegration": number, "interactivity": number, "requirementFit": number, "firstScreenClarity": number }, "needsPolish": boolean, "critiqueSummary": "string", "actionableFeedback": "string", "regionPatches": [{ "selector": "css selector", "issue": "string", "fix": "string" }] }.',
    ].filter(Boolean).join('\n');

    for (const c of candidates) {
      try {
        const p = JSON.parse(stripFence(await callVlm(c, prompt, images))) as {
          aestheticScore?: number; needsPolish?: boolean; critiqueSummary?: string; actionableFeedback?: string;
          dimensions?: { originality?: number; surfaceAndLighting?: number; typographyAndRhythm?: number; spatial3dIntegration?: number; interactivity?: number; requirementFit?: number; firstScreenClarity?: number };
          regionPatches?: Array<{ selector?: string; issue?: string; fix?: string }>;
        };
        const score = Number.isFinite(Number(p.aestheticScore)) ? Math.max(0, Math.min(100, Math.round(Number(p.aestheticScore)))) : 85;
        const dims = p.dimensions;
        const minCore = dims
          ? Math.min(
              Number.isFinite(Number(dims.originality)) ? Number(dims.originality) : 85,
              Number.isFinite(Number(dims.surfaceAndLighting)) ? Number(dims.surfaceAndLighting) : 85,
              Number.isFinite(Number(dims.typographyAndRhythm)) ? Number(dims.typographyAndRhythm) : 85
            )
          : 85;
        const reqFit = dims && Number.isFinite(Number(dims.requirementFit)) ? Number(dims.requirementFit) : 85;
        const firstScreen = dims && Number.isFinite(Number(dims.firstScreenClarity)) ? Number(dims.firstScreenClarity) : 85;
        const needsPolishByFit = reqFit < 78 || firstScreen < 78;
        const needsPolishByRubric = needsPolishByFit || (creativity >= 85 ? (score < 86 || minCore < 78) : Boolean(p.needsPolish ?? score < 82));
        const patchLines = Array.isArray(p.regionPatches)
          ? p.regionPatches.filter((rp) => rp?.selector && rp?.fix).slice(0, 5).map((rp) => `- [${rp.selector}] ${rp.issue ? `${rp.issue}: ` : ''}${rp.fix}`)
          : [];
        const combinedFeedback = [String(p.actionableFeedback ?? ''), patchLines.length ? `TARGETED REGION PATCHES:\n${patchLines.join('\n')}` : ''].filter(Boolean).join('\n').slice(0, 1400);
        vlmResult = { screenshotCaptured: true, aestheticScore: score, needsPolish: needsPolishByRubric || Boolean(p.needsPolish), critiqueSummary: String(p.critiqueSummary ?? '').slice(0, 400), actionableFeedback: combinedFeedback, scoringMode: 'vlm' };
        break;
      } catch { /* next */ }
    }
  }

  if (detViolations.length) {
    return {
      screenshotCaptured: det.screenshotCaptured,
      aestheticScore: Math.min(vlmResult?.aestheticScore ?? 68, Math.max(35, 76 - detViolations.length * 10)),
      needsPolish: true,
      critiqueSummary: `检测到 ${detViolations.length} 项基础布局/边距/极性/3D 清晰度/交互问题：${detViolations.slice(0, 3).join('；')}`.slice(0, 400),
      actionableFeedback: ['MANDATORY LAYOUT, GEOMETRY, POLARITY & 3D VITALITY DEFECTS DETECTED IN HEADLESS CHROME (MUST FIX EVERY ITEM):', ...detViolations.map((v, i) => `${i + 1}. ${v}`), vlmResult?.actionableFeedback ? `\nAdditional Visual Polish Notes:\n${vlmResult.actionableFeedback}` : ''].filter(Boolean).join('\n').slice(0, 2000),
      deterministicViolations: detViolations,
      verifiedInteractions: det.verifiedInteractions,
      scoringMode: vlmResult ? 'vlm' : 'deterministic',
    };
  }
  if (vlmResult) return { ...vlmResult, deterministicViolations: [], verifiedInteractions: det.verifiedInteractions, scoringMode: 'vlm' };
  if (det.screenshotCaptured) {
    const pxTop = auditRenderedPixelColorHarmony(outPng, { creativity: opts?.designCreativity });
    const pxMid = fs.existsSync(midPng) ? auditRenderedPixelColorHarmony(midPng, { creativity: opts?.designCreativity }) : null;
    const pxLow = fs.existsSync(lowPng) ? auditRenderedPixelColorHarmony(lowPng, { creativity: opts?.designCreativity }) : null;
    const failedFrames = [pxTop, pxMid, pxLow].filter((r) => r && !r.passed);
    const satAvg = [pxTop, pxMid, pxLow].filter(Boolean).reduce((s, r) => s + r!.saturatedRatio, 0) / Math.max(1, [pxTop, pxMid, pxLow].filter(Boolean).length);
    const computedScore = Math.max(48, Math.min(82, Math.round(74 - satAvg * 35 - failedFrames.length * 10 + Math.min(6, det.verifiedInteractions * 2))));
    const needsPolish = failedFrames.length > 0;
    return {
      screenshotCaptured: true,
      aestheticScore: computedScore,
      needsPolish,
      critiqueSummary: needsPolish
        ? `无多模态视觉模型下，全页三段像素审计检测到 ${failedFrames.length} 处色彩过饱和/和谐度偏差（确定性工程分 ${computedScore}/100）`
        : `全页三段像素极性、色彩和谐度、3D 画布清晰度与 ${det.verifiedInteractions} 项交互确定性体检通过（确定性工程分 ${computedScore}/100 · 未配置多模态视觉模型，非主观美学评分）`,
      actionableFeedback: needsPolish ? failedFrames.map((f) => f!.violation).filter(Boolean).join('\n') : '',
      deterministicViolations: [],
      verifiedInteractions: det.verifiedInteractions,
      scoringMode: 'deterministic',
    };
  }
  return null;
}
