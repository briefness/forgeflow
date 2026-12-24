import fs from 'node:fs';
import path from 'node:path';
import type { TerminalFormFactor } from '../profiles/terminal-standards.js';
import type { ForgeFlowDB } from '../db.js';
import { fetchWithRetry } from '../runners/llm-transport.js';
import { isPathInsideRoot, redactSecrets, validateLlmBaseUrl } from '../security.js';
import type { IdeationCandidate } from './ideation-sampler.js';
import { detectImageMimeFromBuffer } from './storage.js';
import { loadImageGenSettings } from './taste-and-inspiration.js';

export const DESIGN_ASSETS_DIR_REL = '.pipeline/design-assets';
export const RECOMMENDED_ASSET_MAX_BYTES = 300 * 1024;
const MAX_GENERATED_ASSET_BYTES = 2 * 1024 * 1024;
const ALLOWED_ASSET_FILENAME_RE = /^[a-z0-9][a-z0-9_-]{0,48}\.(?:png|jpg|jpeg|webp)$/i;

export function shouldGenerateBespokeImages(
  requirement: string,
  formFactor: TerminalFormFactor,
  explicitRequest = false
): boolean {
  if (explicitRequest) return true;
  if (formFactor === 'api' || formFactor === 'desktop') return false;
  const lower = requirement.toLowerCase();
  if (/后台管理|内部系统|erp|oa|crm|审批|工单|cli|命令行|纯接口|表格|表单|数据台|仪表盘|对账|账本|财务系统|门诊|病历|政务|admin\s*panel|backoffice|ledger|dashboard|workbench|medical\s*record/i.test(lower)) {
    return false;
  }
  return /咖啡|茶|烘焙|香氛|香水|时尚|服装|珠宝|餐饮|酒店|民宿|建筑|家居|旅行|宠物|摄影|画廊|汽车|新能源|硬件|耳机|相机|手表|游戏|电商|零售|coffee|tea|perfume|fashion|jewelry|hotel|architecture|interior|travel|automotive|hardware|camera|watch|game|commerce|brand/i.test(lower);
}

export function buildColorAlignedImagePrompt(input: {
  projectName: string;
  requirement: string;
  candidate: IdeationCandidate;
  slot?: string;
  negativeSpaceSide?: 'left' | 'right' | 'top' | 'center';
}): string {
  const { candidate, projectName, requirement } = input;
  const inferredSide = input.negativeSpaceSide
    ?? (candidate.heroComposition === 'apple-centered-stage' ? 'top' : 'left');
  const negativeSpaceDirective = inferredSide === 'top'
    ? 'Reserve clean unobstructed negative space in the upper-center for display typography.'
    : inferredSide === 'right'
      ? 'Reserve 70% clean unobstructed negative space on the right for crisp headline overlay.'
      : inferredSide === 'center'
        ? 'Reserve calm unobstructed negative space in the center for primary CTA overlay.'
        : 'Reserve 70% clean unobstructed negative space on the left for crisp headline overlay.';
  return [
    `Editorial studio photography / industrial product visual for "${projectName}" (${requirement.replace(/\s+/g, ' ').trim().slice(0, 140)}).`,
    `Physical mood & metaphor: ${candidate.physicalMetaphor}.`,
    `Strict color grading aligned with UI palette: ${candidate.polarity} backdrop matching ${candidate.bgHex}, subtle key-light tint ${candidate.primaryHex}, tiny specular highlight ${candidate.accentHex}.`,
    negativeSpaceDirective,
    'Crisp soft directional lighting, museum-grade composition.',
    'STRICT NEGATIVE: ZERO text, ZERO watermarks, ZERO logos, NO neon cyber glow, NO plastic 3D glossy blobs, NO stock-photo handshakes, NO busy noisy clutter.',
  ].join(' ');
}

export interface GeneratedDesignAssetsResult {
  generated: string[];
  oversizedWarnings?: string[];
  skippedReason?: 'not_configured' | 'disabled' | 'failed';
  error?: string;
}

export async function generateLocalDesignAssets(input: {
  db: ForgeFlowDB;
  workspacePath: string;
  projectName: string;
  requirement: string;
  candidate: IdeationCandidate;
  maxImages?: number;
  fetchImpl?: typeof fetch;
}): Promise<GeneratedDesignAssetsResult> {
  const cfg = loadImageGenSettings(input.db);
  if (!cfg.enabled) return { generated: [], skippedReason: 'disabled' };
  if (!cfg.apiKey) return { generated: [], skippedReason: 'not_configured' };

  const count = Math.max(1, Math.min(2, input.maxImages ?? 1));
  const outDir = path.join(input.workspacePath, DESIGN_ASSETS_DIR_REL);
  const generated: string[] = [];
  const oversizedWarnings: string[] = [];
  const doFetch = input.fetchImpl ?? fetchWithRetry;

  try {
    const safeBase = validateLlmBaseUrl(cfg.baseUrl).replace(/\/+$/, '');
    for (let i = 1; i <= count; i++) {
      const prompt = buildColorAlignedImagePrompt({
        projectName: input.projectName,
        requirement: input.requirement,
        candidate: input.candidate,
        slot: `hero-visual-${i}`,
      });
      let imgBuf: Buffer | null = null;

      if (cfg.provider === 'gemini') {
        const endpoint = `${safeBase}/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
        const res = await doFetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { responseModalities: ['IMAGE'] },
          }),
        });
        if (!res.ok) throw new Error(`ImageGen Gemini HTTP ${res.status}: ${redactSecrets(await res.text()).slice(0, 180)}`);
        const j = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string } }> } }> };
        const b64 = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData?.data;
        if (b64) imgBuf = Buffer.from(b64, 'base64');
      } else {
        const endpoint = `${safeBase}/images/generations`;
        const res = await doFetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
          body: JSON.stringify({ model: cfg.model, prompt, n: 1, size: '1024x1024', response_format: 'b64_json' }),
        });
        if (!res.ok) throw new Error(`ImageGen HTTP ${res.status}: ${redactSecrets(await res.text()).slice(0, 180)}`);
        const j = (await res.json()) as { data?: Array<{ b64_json?: string }> };
        const b64 = j.data?.[0]?.b64_json;
        if (b64) imgBuf = Buffer.from(b64, 'base64');
      }

      if (!imgBuf || imgBuf.length === 0 || imgBuf.length > MAX_GENERATED_ASSET_BYTES) continue;
      const detected = detectImageMimeFromBuffer(imgBuf);
      if (!detected) continue;
      fs.mkdirSync(outDir, { recursive: true });
      const filename = `hero-visual-${i}.${detected.ext}`;
      fs.writeFileSync(path.join(outDir, filename), imgBuf);
      generated.push(`${DESIGN_ASSETS_DIR_REL}/${filename}`);
      if (imgBuf.length > RECOMMENDED_ASSET_MAX_BYTES) {
        oversizedWarnings.push(`${filename} 体积 ${Math.round(imgBuf.length / 1024)}KB（建议压缩为 WebP <= 300KB）`);
      }
    }
    return { generated, ...(oversizedWarnings.length ? { oversizedWarnings } : {}) };
  } catch (err) {
    return {
      generated,
      skippedReason: 'failed',
      error: redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 220),
    };
  }
}

export function readDesignAssetBuffer(
  workspacePath: string,
  filename: string
): { buffer: Buffer; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' } | null {
  if (!ALLOWED_ASSET_FILENAME_RE.test(filename)) return null;
  const assetsRoot = path.join(workspacePath, DESIGN_ASSETS_DIR_REL);
  const abs = path.join(assetsRoot, filename);
  if (!isPathInsideRoot(assetsRoot, abs) || !fs.existsSync(abs)) return null;
  const buf = fs.readFileSync(abs);
  if (buf.length === 0 || buf.length > MAX_GENERATED_ASSET_BYTES) return null;
  const detected = detectImageMimeFromBuffer(buf);
  if (!detected) return null;
  return { buffer: buf, mimeType: detected.mimeType };
}

export function inlineLocalDesignAssets(workspacePath: string, html: string): string {
  return html.replace(
    /\bsrc=["'](?:\.?\/?(?:\.pipeline\/)?)design-assets\/([a-z0-9][a-z0-9_-]{0,48}\.(?:png|jpg|jpeg|webp))["']/gi,
    (full, filename: string) => {
      const asset = readDesignAssetBuffer(workspacePath, filename);
      if (!asset) return full;
      return `src="data:${asset.mimeType};base64,${asset.buffer.toString('base64')}"`;
    }
  );
}
