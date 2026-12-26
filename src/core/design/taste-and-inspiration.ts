import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ForgeFlowDB } from '../db.js';
import type { ExtractedUrlStyleDna } from '../aesthetic-intelligence.js';
import { decryptSecretValue, encryptSecretValue } from '../security.js';

export type TasteCategory = 'palette' | 'layout' | 'typography' | 'motion' | 'craft';
export type TasteRuleSource = 'manual' | 'gate-approve' | 'gate-revision' | 'variant-pick';

export interface TasteRule {
  id: string;
  text: string;
  category: TasteCategory;
  source: TasteRuleSource;
  createdAt: string;
}

export interface TasteProfile {
  updatedAt: string;
  likes: TasteRule[];
  dislikes: TasteRule[];
  customMarkdown: string;
}

export interface DesignInspirationRecord {
  id: string;
  name: string;
  sourceUrl: string;
  category: string;
  tags: string[];
  dna: Partial<ExtractedUrlStyleDna> & Record<string, unknown>;
  crossDomainNote: string;
  screenshotBase64: string | null;
  createdAt: string;
}

export type ImageGenProvider = 'openai' | 'gemini' | 'openai-compatible';

export interface ImageGenSettings {
  enabled: boolean;
  provider: ImageGenProvider;
  baseUrl: string;
  model: string;
  apiKeyEnc?: string | null;
  updatedAt: string;
}

export interface ImageGenSettingsSummary {
  enabled: boolean;
  provider: ImageGenProvider;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  maskedKeyHint: string | null;
  updatedAt: string | null;
}

const TASTE_SETTING_KEY = 'user_taste_profile_v1';
const IMAGE_GEN_SETTING_KEY = 'image_gen_config_v1';
const MAX_AUTO_RULES = 12;

export const DEFAULT_IMAGE_GEN_BASE_URLS: Readonly<Record<ImageGenProvider, string>> = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  'openai-compatible': 'https://api.openai.com/v1',
};

export const DEFAULT_IMAGE_GEN_MODELS: Readonly<Record<ImageGenProvider, string>> = {
  openai: 'gpt-image-1',
  gemini: 'gemini-2.5-flash-image',
  'openai-compatible': 'gpt-image-1',
};

export function createEmptyTasteProfile(): TasteProfile {
  return { updatedAt: new Date().toISOString(), likes: [], dislikes: [], customMarkdown: '' };
}

function classifyTasteCategory(text: string): TasteCategory {
  if (/色|配色|深色|浅色|黑|白|霓虹|荧光|对比|极性|color|hue|palette|dark|light|neon|contrast/i.test(text)) return 'palette';
  if (/字体|字号|衬线|无衬线|等宽|字距|排版|font|serif|mono|type|tracking|kerning/i.test(text)) return 'typography';
  if (/动效|动画|3d|webgl|滚动|过渡|弹性|静态|motion|animat|scroll|spring|parallax/i.test(text)) return 'motion';
  if (/留白|间距|网格|卡片|导航|布局|分栏|密度|layout|grid|space|whitespace|padding|card|nav|sidebar/i.test(text)) return 'layout';
  return 'craft';
}

function normalizeTasteRuleText(raw: string): string {
  return raw.replace(/\s+/g, ' ').replace(/^[，,;；。.!！\-*•\d.)\s]+|[，,;；。.!！\s]+$/g, '').trim().slice(0, 120);
}

function deduplicateRules(rules: TasteRule[], maxAuto = MAX_AUTO_RULES): TasteRule[] {
  const seen = new Set<string>();
  const manual: TasteRule[] = [];
  const auto: TasteRule[] = [];
  for (const r of rules) {
    const clean = normalizeTasteRuleText(r.text);
    if (clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const normalized: TasteRule = { ...r, text: clean };
    if (r.source === 'manual') manual.push(normalized);
    else auto.push(normalized);
  }
  return [...manual, ...auto.slice(-maxAuto)];
}

export function renderTasteProfileMarkdown(profile: TasteProfile): string {
  const lines = [
    '# Personal Design Taste Profile (`TASTE.md`)',
    '',
    `> Updated: ${profile.updatedAt}`,
    '> Edit this profile inside ForgeFlow → Taste & Inspirations Studio.',
    '',
    '## Preferred Aesthetics (Likes)',
    ...(profile.likes.length ? profile.likes.map((r) => `- [${r.category}] ${r.text} _(source: ${r.source})_`) : ['- _(none yet)_']),
    '',
    '## Avoid / Reject (Dislikes)',
    ...(profile.dislikes.length ? profile.dislikes.map((r) => `- [${r.category}] ${r.text} _(source: ${r.source})_`) : ['- _(none yet)_']),
  ];
  if (profile.customMarkdown.trim()) {
    lines.push('', '## Custom Notes', profile.customMarkdown.trim());
  }
  return `${lines.join('\n')}\n`;
}

export function loadTasteProfile(db: ForgeFlowDB, dataDir?: string): TasteProfile {
  const stored = db.getAppSetting<Partial<TasteProfile>>(TASTE_SETTING_KEY);
  const profile: TasteProfile = {
    updatedAt: typeof stored?.updatedAt === 'string' ? stored.updatedAt : new Date().toISOString(),
    likes: Array.isArray(stored?.likes) ? stored.likes.filter((r) => typeof r?.text === 'string') : [],
    dislikes: Array.isArray(stored?.dislikes) ? stored.dislikes.filter((r) => typeof r?.text === 'string') : [],
    customMarkdown: typeof stored?.customMarkdown === 'string' ? stored.customMarkdown.slice(0, 4000) : '',
  };
  if (dataDir) {
    const mdPath = path.join(dataDir, 'TASTE.md');
    if (!fs.existsSync(mdPath)) {
      try {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(mdPath, renderTasteProfileMarkdown(profile), 'utf8');
      } catch { /* non-fatal */ }
    }
  }
  return profile;
}

export function saveTasteProfile(db: ForgeFlowDB, input: Partial<TasteProfile>, dataDir?: string): TasteProfile {
  const existing = loadTasteProfile(db);
  const next: TasteProfile = {
    updatedAt: new Date().toISOString(),
    likes: deduplicateRules(Array.isArray(input.likes) ? input.likes : existing.likes),
    dislikes: deduplicateRules(Array.isArray(input.dislikes) ? input.dislikes : existing.dislikes),
    customMarkdown: typeof input.customMarkdown === 'string' ? input.customMarkdown.slice(0, 4000) : existing.customMarkdown,
  };
  db.setAppSetting(TASTE_SETTING_KEY, next);
  const targetDir = dataDir ?? db.getDataDir();
  if (targetDir) {
    try {
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'TASTE.md'), renderTasteProfileMarkdown(next), 'utf8');
    } catch { /* non-fatal */ }
  }
  return next;
}

export function extractTasteRulesFromGateFeedback(
  note: string,
  action: 'approve' | 'changes_requested',
  approvedContext?: { polarity?: string; displayFont?: string; heroComposition?: string; source?: TasteRuleSource }
): { likes: TasteRule[]; dislikes: TasteRule[] } {
  const now = new Date().toISOString();
  const likes: TasteRule[] = [];
  const dislikes: TasteRule[] = [];
  const source: TasteRuleSource = approvedContext?.source ?? (action === 'approve' ? 'gate-approve' : 'gate-revision');

  const stripped = String(note ?? '')
    .replace(/\[AESTHETIC_PIVOT\]|\[EXPLORE_VARIANTS\]|\[AESTHETIC_CREATIVITY:\d+\]|\[SELECT_VARIANT:[a-z0-9_-]+\]|\[SURGICAL_PATCH:[^\]]+\]|\[仅重塑 UI 视觉与交互原型\]|\[UI Prototype Only\]|\[调整数据库 Schema 与接口契约\]/gi, ' ')
    .replace(/请彻底换一套截然不同的世界级审美方向[\s\S]*?高级感）。/g, ' ')
    .replace(/请按设计创意度\s*\d+\/100\s*重塑当前\s*UI\s*原型[\s\S]*?底线）。/g, ' ')
    .replace(/补充要求[:：]/g, ' ')
    .trim();

  const clauses = stripped.split(/[；;。\n!！]+/).map(normalizeTasteRuleText).filter((c) => c.length >= 3 && c.length <= 100);
  const dislikeRe = /(?:不要|去掉|别用|禁止|避免|减少|太花哨|太丑|太挤|太乱|太亮|太暗|太浮夸|不想要|不喜欢|\bavoid\b|\bno\s+|\bdon['’]?t\b|\bremove\b|\btoo\s+(?:crowded|busy|loud|neon|bright|dark|flashy|generic))/i;
  const likeRe = /(?:喜欢|保留|很好|不错|惊艳|优雅|克制|高级|清爽|舒服|更喜欢|偏爱|保持|\blove\b|\blike\b|\bprefer\b|\bkeep\b|\bclean\b|\brestrained\b|\belegant\b|\bgorgeous\b)/i;

  for (const clause of clauses) {
    if (/https?:\/\//i.test(clause)) continue;
    const category = classifyTasteCategory(clause);
    const id = `tr-${crypto.randomBytes(4).toString('hex')}`;
    if (dislikeRe.test(clause)) dislikes.push({ id, text: clause, category, source, createdAt: now });
    else if (likeRe.test(clause) || action === 'approve') likes.push({ id, text: clause, category, source, createdAt: now });
    else dislikes.push({ id, text: clause, category, source, createdAt: now });
  }

  if (action === 'approve' && approvedContext) {
    if (approvedContext.displayFont && approvedContext.displayFont !== 'system') {
      likes.push({ id: `tr-${crypto.randomBytes(4).toString('hex')}`, text: `展示字体偏好 ${approvedContext.displayFont}`, category: 'typography', source, createdAt: now });
    }
    if (approvedContext.heroComposition && approvedContext.heroComposition !== 'mobile-native-card-stream') {
      likes.push({ id: `tr-${crypto.randomBytes(4).toString('hex')}`, text: `版式认可 ${approvedContext.heroComposition}`, category: 'layout', source, createdAt: now });
    }
  }
  return { likes: deduplicateRules(likes), dislikes: deduplicateRules(dislikes) };
}

export function mergeTasteRulesIntoProfile(
  db: ForgeFlowDB,
  incoming: { likes: TasteRule[]; dislikes: TasteRule[] },
  dataDir?: string
): TasteProfile {
  if (!incoming.likes.length && !incoming.dislikes.length) return loadTasteProfile(db, dataDir);
  const current = loadTasteProfile(db, dataDir);
  return saveTasteProfile(db, {
    likes: [...current.likes, ...incoming.likes],
    dislikes: [...current.dislikes, ...incoming.dislikes],
    customMarkdown: current.customMarkdown,
  }, dataDir);
}

export function formatTasteProfileForPrompt(profile: TasteProfile | null | undefined): string {
  if (!profile) return '';
  const likes = profile.likes.slice(-5).map((r) => r.text).join('; ');
  const dislikes = profile.dislikes.slice(-5).map((r) => r.text).join('; ');
  const notes = profile.customMarkdown.trim().replace(/\s+/g, ' ').slice(0, 100);
  if (!likes && !dislikes && !notes) return '';
  const parts = [
    likes ? `Prefer: ${likes}` : '',
    dislikes ? `Avoid: ${dislikes}` : '',
    notes ? `Notes: ${notes}` : '',
  ].filter(Boolean);
  return `TASTE.md: ${parts.join(' | ')}`.slice(0, 320);
}

export function pickCrossDomainInspiration(
  inspirations: readonly DesignInspirationRecord[],
  requirement: string,
  creativity: number
): DesignInspirationRecord | null {
  if (!inspirations.length) return null;
  const reqLower = requirement.toLowerCase();
  const domainTokens = [
    { key: 'finance', re: /金融|交易|钱包|支付|虚拟币|crypto|defi|fintech|bank|trade/i },
    { key: 'commerce', re: /咖啡|茶|香氛|时尚|电商|零售|hotel|coffee|fashion|shop|luxury/i },
    { key: 'devtools', re: /ai|开发者|工具|云|saas|dashboard|dev|code|infra/i },
    { key: 'editorial', re: /杂志|画册|博客|建筑|设计|editorial|studio|arch|portfolio/i },
  ];
  const matchedDomain = domainTokens.find((d) => d.re.test(reqLower))?.key ?? 'general';

  if (creativity >= 65) {
    const crossDomain = inspirations.find((item) => {
      const cat = `${item.category} ${item.tags.join(' ')}`.toLowerCase();
      return matchedDomain === 'general' || !cat.includes(matchedDomain);
    });
    if (crossDomain) return crossDomain;
  }
  const sameDomain = inspirations.find((item) => `${item.category} ${item.tags.join(' ')}`.toLowerCase().includes(matchedDomain));
  return sameDomain ?? inspirations[0] ?? null;
}

export function formatInspirationAnchorForPrompt(item: DesignInspirationRecord | null | undefined): string {
  if (!item) return '';
  const dna = item.dna ?? {};
  const bits = [
    dna.polarity ? `polarity=${dna.polarity}` : '',
    dna.backgroundColor ? `bg=${dna.backgroundColor}` : '',
    dna.accentColor ? `accent=${dna.accentColor}` : '',
    dna.headingFont ? `font=${String(dna.headingFont).split(',')[0]}` : '',
    dna.heroLayout ? `hero=${dna.heroLayout}` : '',
    item.crossDomainNote ? item.crossDomainNote.slice(0, 70) : '',
  ].filter(Boolean);
  return `Inspiration "${item.name}" (${item.category}): ${bits.join(', ')}`.slice(0, 280);
}

function maskKey(raw: string): string {
  const s = raw.trim();
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

export function loadImageGenSettings(db: ForgeFlowDB): (ImageGenSettings & { apiKey: string | null }) {
  const stored = db.getAppSetting<Partial<ImageGenSettings>>(IMAGE_GEN_SETTING_KEY);
  const provider: ImageGenProvider =
    stored?.provider === 'gemini' || stored?.provider === 'openai-compatible' ? stored.provider : 'openai';
  let apiKey: string | null = null;
  if (stored?.apiKeyEnc) {
    try { apiKey = decryptSecretValue(stored.apiKeyEnc).trim() || null; } catch { apiKey = null; }
  }
  return {
    enabled: Boolean(stored?.enabled),
    provider,
    baseUrl: typeof stored?.baseUrl === 'string' && stored.baseUrl.trim() ? stored.baseUrl.trim() : DEFAULT_IMAGE_GEN_BASE_URLS[provider],
    model: typeof stored?.model === 'string' && stored.model.trim() ? stored.model.trim() : DEFAULT_IMAGE_GEN_MODELS[provider],
    apiKeyEnc: stored?.apiKeyEnc ?? null,
    apiKey,
    updatedAt: typeof stored?.updatedAt === 'string' ? stored.updatedAt : '',
  };
}

export function getImageGenSettingsSummary(db: ForgeFlowDB): ImageGenSettingsSummary {
  const cfg = loadImageGenSettings(db);
  return {
    enabled: cfg.enabled,
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    hasApiKey: Boolean(cfg.apiKey),
    maskedKeyHint: cfg.apiKey ? maskKey(cfg.apiKey) : null,
    updatedAt: cfg.updatedAt || null,
  };
}

export function saveImageGenSettings(
  db: ForgeFlowDB,
  input: { enabled?: boolean; provider?: ImageGenProvider; baseUrl?: string; model?: string; apiKey?: string | null; clearApiKey?: boolean }
): ImageGenSettingsSummary {
  const cur = loadImageGenSettings(db);
  const provider: ImageGenProvider =
    input.provider === 'gemini' || input.provider === 'openai-compatible' || input.provider === 'openai'
      ? input.provider
      : cur.provider;
  const apiKeyEnc = input.clearApiKey
    ? null
    : typeof input.apiKey === 'string' && input.apiKey.trim()
      ? encryptSecretValue(input.apiKey.trim())
      : (cur.apiKeyEnc ?? null);
  const next: ImageGenSettings = {
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : cur.enabled,
    provider,
    baseUrl: typeof input.baseUrl === 'string' && input.baseUrl.trim() ? input.baseUrl.trim() : (input.provider && input.provider !== cur.provider ? DEFAULT_IMAGE_GEN_BASE_URLS[provider] : cur.baseUrl),
    model: typeof input.model === 'string' && input.model.trim() ? input.model.trim() : (input.provider && input.provider !== cur.provider ? DEFAULT_IMAGE_GEN_MODELS[provider] : cur.model),
    apiKeyEnc,
    updatedAt: new Date().toISOString(),
  };
  db.setAppSetting(IMAGE_GEN_SETTING_KEY, next);
  return getImageGenSettingsSummary(db);
}
