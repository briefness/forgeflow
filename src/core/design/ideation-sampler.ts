import fs from 'node:fs';
import path from 'node:path';
import type { TerminalFormFactor } from '../profiles/terminal-standards.js';
import { DISPLAY_FONT_CATALOG, isDisplayFontId, selectDisplayFontForVoice, type DisplayFontId } from '../profiles/kits/display-fonts.js';
import {
  hexToHueSaturation,
  hueDistanceDeg,
  type HeroCompositionId,
  type SurfaceArchetypeId,
  type TypographyVoiceId,
  type WebglHarmonyPresetId,
} from './aesthetic-director.js';
import { clampCreativity, evaluateTokenColorHarmony, oklchToHex } from './color-harmony.js';
import type { DesignFingerprint } from '../design-brief.js';

export const DESIGN_IDEATION_REL = '.pipeline/design-ideation.json';

export interface SignatureArtifactSpec {
  name: string;
  interactionModel: string;
  renderer: 'dom-interactive' | 'svg-craft' | '2d-canvas' | 'webgl-3d';
  webglPreset?: WebglHarmonyPresetId;
}

export interface IdeationCandidate {
  id: string;
  title: string;
  typicalityProb: number;
  physicalMetaphor: string;
  polarity: 'dark' | 'light';
  primaryHueDeg: number;
  primaryHex: string;
  bgHex: string;
  accentHex: string;
  heroComposition: HeroCompositionId;
  surfaceArchetype: SurfaceArchetypeId;
  typographyVoice: TypographyVoiceId;
  displayFontId: DisplayFontId;
  customSpatialConcept?: string;
  declarative3dScene?: Record<string, unknown>;
  signatureArtifact: SignatureArtifactSpec;
  rationale: string;
}

export interface IdeationSession {
  generatedAt: string;
  creativity: number;
  source: 'llm-verbalized-sampling' | 'deterministic-qd-archive';
  candidates: IdeationCandidate[];
  selectedIds: string[];
  activeSelectedId: string;
}

export interface VerbalizedIdeationInput {
  projectName: string;
  requirement: string;
  workspacePath: string;
  formFactor: TerminalFormFactor;
  isMobile: boolean;
  creativity: number;
  recentFingerprints?: readonly DesignFingerprint[];
  tastePromptBlock?: string | null;
  inspirationAnchorBlock?: string | null;
  count?: number;
  callJsonLlm?: (prompt: string) => Promise<string>;
}

const VALID_HEROES = new Set<HeroCompositionId>([
  'apple-centered-stage',
  'linear-product-window',
  'editorial-asymmetric-spread',
  'direct-interactive-workbench',
  'swiss-indexed-grid',
  'mobile-native-card-stream',
]);
const VALID_SURFACES = new Set<SurfaceArchetypeId>(['hairline-flat', 'optical-soft-shadow', 'archival-framed', 'tactile-elevated']);
const VALID_VOICES = new Set<TypographyVoiceId>(['editorial-serif-display', 'geometric-precision-sans', 'tabular-instrument-mono', 'expressive-studio-contrast']);
const VALID_RENDERERS = new Set<SignatureArtifactSpec['renderer']>(['dom-interactive', 'svg-craft', '2d-canvas', 'webgl-3d']);

const stableHash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
};

function domainArtifactBlueprints(requirement: string): SignatureArtifactSpec[] {
  const lower = requirement.toLowerCase();
  if (/虚拟币|交易|交易所|金融|钱包|行情|量化|defi|crypto|web3|fintech|trade|wallet/i.test(lower)) {
    return [
      { name: '交互式深度行情与流动性脉冲图', interactionModel: '悬停十字准星联动成交价/挂单深度与周期切换', renderer: '2d-canvas' },
      { name: '参数化多面体清算引擎雕塑', interactionModel: '随鼠标/滚动折射角度变化并联动风险参数切换', renderer: 'webgl-3d', webglPreset: 'orbital-sculpture' },
      { name: '实时资产配比与滑点模拟试算台', interactionModel: '拖动仓位滑块即时更新预估收益、费率与风险等级', renderer: 'dom-interactive' },
      { name: 'SVG 精密资金流拓扑链路图', interactionModel: '点击节点展开清结算路径与实时确认延迟', renderer: 'svg-craft' },
      { name: '力场粒子全网订单簿星图', interactionModel: '指针牵引三维粒子流呈现买卖盘聚集与波动率呼吸', renderer: 'webgl-3d', webglPreset: 'kinetic-swarm' },
    ];
  }
  if (/咖啡|茶|香氛|烘焙|时尚|电商|酒店|餐饮|品牌|coffee|tea|perfume|fashion|hotel|commerce|luxury/i.test(lower)) {
    return [
      { name: '风味/香调极坐标交互罗盘', interactionModel: '点击或拖拽坐标轴即时筛选匹配单品与冲煮/佩戴曲线', renderer: 'svg-craft' },
      { name: '光学焦散材质光影画布', interactionModel: '随滚动与指针缓慢折射暖光波纹呼应器皿/香水质感', renderer: 'webgl-3d', webglPreset: 'caustics' },
      { name: '手账式图文分章赏鉴画册', interactionModel: '平滑切换产区/年份/工艺章节并弹出风味参数卡', renderer: 'dom-interactive' },
      { name: '实时萃取/温控时间轴仪器', interactionModel: '切换冲泡比例/浓度档位动态重绘时间曲线', renderer: '2d-canvas' },
      { name: '陶瓷质感参数化器型雕塑', interactionModel: '拖动观察角度体验釉面高光与极简留白构图', renderer: 'webgl-3d', webglPreset: 'polyhedron' },
    ];
  }
  if (/ai|智能体|开发者|云|编译|引擎|工作流|api|devtools|cloud|agent|infra/i.test(lower)) {
    return [
      { name: '可交互节点工作流执行预览窗', interactionModel: '切换运行场景实时高亮 DAG 节点流转与耗时指标', renderer: 'dom-interactive' },
      { name: '光束体积场实时推理脉络', interactionModel: '低饱和度环境体积光束配合顶部遥测数字呼吸', renderer: 'webgl-3d', webglPreset: 'beams' },
      { name: 'SVG 架构调用链自绘线稿', interactionModel: '滚动触发连线绘制并悬停检查请求 P99 延迟', renderer: 'svg-craft' },
      { name: '交互式力场 Token 拓扑星图', interactionModel: '鼠标扰动三维粒子簇展示上下文路由与语义聚集', renderer: 'webgl-3d', webglPreset: 'constellation-globe' },
      { name: '实时流式压测地形监控台', interactionModel: '拨动并发挡位实时扰动三维透视点阵地形与吞吐读数', renderer: 'webgl-3d', webglPreset: 'terrain-lattice' },
    ];
  }
  return [
    { name: '直觉式交互产品工作视窗', interactionModel: '无需登录直接筛选、排序、切换状态并查看实时详情抽屉', renderer: 'dom-interactive' },
    { name: 'SVG 精密系统拓扑自绘示意图', interactionModel: '随滚动与选项卡平滑绘制关键业务流程节点', renderer: 'svg-craft' },
    { name: '参数化晶体折光品牌雕塑', interactionModel: '克制置于主舞台侧面随指针微旋折射品牌主色', renderer: 'webgl-3d', webglPreset: 'polyhedron' },
    { name: '领域动态趋势 2D 实时画布', interactionModel: '交互切换时间维度与分组，丝滑重绘数据曲线', renderer: '2d-canvas' },
    { name: '等高线拓扑微环境背景', interactionModel: '瑞士制图风等高线随滚动缓慢呼吸位移', renderer: 'webgl-3d', webglPreset: 'contour' },
  ];
}

function makePalette(polarity: 'dark' | 'light', hueDeg: number, chroma: number): { bgHex: string; primaryHex: string; accentHex: string } {
  const h = ((hueDeg % 360) + 360) % 360;
  const accentH = (h + 42) % 360;
  if (polarity === 'dark') {
    return {
      bgHex: oklchToHex(0.145, Math.min(0.014, chroma * 0.14), h),
      primaryHex: oklchToHex(0.74, Math.max(0.11, Math.min(0.18, chroma)), h),
      accentHex: oklchToHex(0.78, Math.max(0.09, Math.min(0.16, chroma * 0.9)), accentH),
    };
  }
  return {
    bgHex: oklchToHex(0.978, Math.min(0.009, chroma * 0.08), h),
    primaryHex: oklchToHex(0.42, Math.max(0.1, Math.min(0.17, chroma)), h),
    accentHex: oklchToHex(0.54, Math.max(0.09, Math.min(0.15, chroma * 0.85)), accentH),
  };
}

export function buildDeterministicQdCandidates(input: {
  projectName: string;
  requirement: string;
  isMobile: boolean;
  creativity: number;
  recentFingerprints?: readonly DesignFingerprint[];
}): IdeationCandidate[] {
  const seed = stableHash(`${input.projectName}::${input.requirement}`);
  const artifacts = domainArtifactBlueprints(input.requirement);
  const baseHue = (seed % 360);
  const isMobile = input.isMobile;
  const heroChoices: HeroCompositionId[] = isMobile
    ? ['mobile-native-card-stream', 'mobile-native-card-stream', 'mobile-native-card-stream', 'mobile-native-card-stream', 'mobile-native-card-stream']
    : ['linear-product-window', 'apple-centered-stage', 'editorial-asymmetric-spread', 'swiss-indexed-grid', 'direct-interactive-workbench'];

  const specs: Array<{
    title: string; prob: number; metaphor: string; polarity: 'dark' | 'light';
    hueOffset: number; chroma: number; surface: SurfaceArchetypeId; voice: TypographyVoiceId; rationale: string;
  }> = [
    {
      title: '精密单色产品视窗', prob: 0.42, metaphor: '拉丝阳极氧化铝操作台与 1px 精密发丝刻度',
      polarity: 'light', hueOffset: 0, chroma: 0.11, surface: 'hairline-flat', voice: 'geometric-precision-sans',
      rationale: '最稳健的旗舰科技秩序感，零装饰噪音，信息效率最高。',
    },
    {
      title: '居中光影产品主舞台', prob: 0.26, metaphor: '暗房聚光展柜下的单件工业雕塑与宽阔呼吸留白',
      polarity: 'dark', hueOffset: 78, chroma: 0.14, surface: 'optical-soft-shadow', voice: 'geometric-precision-sans',
      rationale: '强首屏聚焦与滚动缩放叙事，平衡高级感与辨识度。',
    },
    {
      title: '非对称人文画册展板', prob: 0.14, metaphor: '日本独立艺术刊物：棉纸底色、铅字衬线与大面积不对称留白',
      polarity: 'light', hueOffset: 152, chroma: 0.13, surface: 'archival-framed', voice: 'editorial-serif-display',
      rationale: '长尾高品位方向：打破千篇一律的 SaaS 卡片墙，以出版级排版取胜。',
    },
    {
      title: '瑞士精密仪器索引矩阵', prob: 0.11, metaphor: '博朗工业仪表与瑞士网格海报：编号索引、等宽读数、锐利齐边',
      polarity: 'dark', hueOffset: 226, chroma: 0.15, surface: 'hairline-flat', voice: 'tabular-instrument-mono',
      rationale: '长尾高辨识方向：强工程可信度与高对比结构张力。',
    },
    {
      title: '先锋破格空间海报流', prob: 0.07, metaphor: '包豪斯几何雕塑撞上实验光影：高反差展示字阶与破格 5/7 节奏',
      polarity: (seed % 2 === 0 ? 'dark' : 'light'), hueOffset: 292, chroma: 0.17, surface: 'tactile-elevated', voice: 'expressive-studio-contrast',
      rationale: '极端长尾创意方向：最大胆的视觉隐喻、字体反差与镇馆交互物。',
    },
  ];

  return specs.map((s, idx) => {
    const hue = (baseHue + s.hueOffset) % 360;
    const palette = makePalette(s.polarity, hue, s.chroma);
    const voice: TypographyVoiceId = isMobile && (s.voice === 'editorial-serif-display' || s.voice === 'expressive-studio-contrast')
      ? (idx % 2 === 0 ? 'geometric-precision-sans' : 'tabular-instrument-mono')
      : s.voice;
    const displayFontId = selectDisplayFontForVoice(voice, s.prob <= 0.18 ? Math.max(input.creativity, 72) : input.creativity, isMobile);
    const artifact = artifacts[idx % artifacts.length]!;
    return {
      id: `v${idx + 1}`,
      title: s.title,
      typicalityProb: s.prob,
      physicalMetaphor: s.metaphor,
      polarity: s.polarity,
      primaryHueDeg: hue,
      primaryHex: palette.primaryHex,
      bgHex: palette.bgHex,
      accentHex: palette.accentHex,
      heroComposition: heroChoices[idx]!,
      surfaceArchetype: isMobile ? 'tactile-elevated' : s.surface,
      typographyVoice: voice,
      displayFontId,
      signatureArtifact: artifact,
      rationale: s.rationale,
    };
  });
}

function noveltyScoreAgainst(cand: IdeationCandidate, refs: ReadonlyArray<{ polarity?: string; primaryHueDeg?: number | null; heroComposition?: string | null; displayFontId?: string | null }>): number {
  if (!refs.length) return 1;
  let score = 0;
  for (const r of refs) {
    if (r.polarity && r.polarity !== 'unknown' && r.polarity !== cand.polarity) score += 1.2;
    if (typeof r.primaryHueDeg === 'number') score += Math.min(180, hueDistanceDeg(cand.primaryHueDeg, r.primaryHueDeg)) / 90;
    if (r.heroComposition && r.heroComposition !== cand.heroComposition) score += 1.0;
    if (r.displayFontId && r.displayFontId !== cand.displayFontId) score += 0.6;
  }
  return score / refs.length;
}

export function sampleCandidatesByCreativity(
  candidates: readonly IdeationCandidate[],
  creativity: number,
  recentFingerprints: readonly DesignFingerprint[] = [],
  count = 1
): IdeationCandidate[] {
  if (!candidates.length) return [];
  const c = clampCreativity(creativity);
  const k = Math.max(1, Math.min(candidates.length, count));
  const recentRefs = recentFingerprints.map((fp) => {
    const hs = hexToHueSaturation(fp.primaryHex);
    return {
      polarity: fp.polarity,
      primaryHueDeg: hs && hs.sat >= 0.12 ? hs.hue : null,
      heroComposition: null,
    };
  });

  let pool: IdeationCandidate[];
  if (c <= 35) {
    pool = [...candidates].sort((a, b) => b.typicalityProb - a.typicalityProb);
  } else if (c <= 65) {
    pool = [...candidates].sort((a, b) => {
      const midA = a.typicalityProb >= 0.14 && a.typicalityProb <= 0.36 ? 1 : 0;
      const midB = b.typicalityProb >= 0.14 && b.typicalityProb <= 0.36 ? 1 : 0;
      if (midA !== midB) return midB - midA;
      return noveltyScoreAgainst(b, recentRefs) - noveltyScoreAgainst(a, recentRefs);
    });
  } else {
    const sortedAsc = [...candidates].sort((a, b) => a.typicalityProb - b.typicalityProb);
    const longTail = sortedAsc.filter((item) => item.typicalityProb <= 0.18);
    pool = longTail.length >= Math.min(k, 2) ? longTail : sortedAsc.slice(0, Math.max(k, Math.ceil(sortedAsc.length * 0.6)));
    pool.sort((a, b) => {
      const diff = noveltyScoreAgainst(b, recentRefs) - noveltyScoreAgainst(a, recentRefs);
      return Math.abs(diff) > 0.15 ? diff : a.typicalityProb - b.typicalityProb;
    });
  }

  const chosen: IdeationCandidate[] = [pool[0]!];
  const remaining = [...candidates].filter((item) => item.id !== chosen[0]!.id);
  while (chosen.length < k && remaining.length > 0) {
    // At high creativity prefer remaining long-tail items first, then maximize pairwise orthogonality
    const ranked = remaining.map((cand) => {
      const pairNovelty = noveltyScoreAgainst(cand, chosen);
      const recentNov = noveltyScoreAgainst(cand, recentRefs);
      const tailBonus = c >= 66 && cand.typicalityProb <= 0.18 ? 1.4 : c <= 35 ? cand.typicalityProb * 2 : 0.2;
      return { cand, score: pairNovelty * 1.6 + recentNov * 0.5 + tailBonus };
    }).sort((a, b) => b.score - a.score);
    const pick = ranked[0]!.cand;
    chosen.push(pick);
    const idx = remaining.findIndex((r) => r.id === pick.id);
    if (idx >= 0) remaining.splice(idx, 1);
  }
  return chosen.map((item, i) => ({ ...item, id: `v${i + 1}` }));
}

const DESKTOP_VALID_HEROES = new Set<HeroCompositionId>([
  'apple-centered-stage',
  'linear-product-window',
  'editorial-asymmetric-spread',
  'direct-interactive-workbench',
  'swiss-indexed-grid',
]);
const clipCleanText = (raw: string, maxLen: number): string => {
  const s = raw.replace(/\s+/g, ' ').trim();
  if (s.length <= maxLen) return s;
  const sub = s.slice(0, maxLen);
  const lastSep = Math.max(sub.lastIndexOf(' '), sub.lastIndexOf('，'), sub.lastIndexOf('。'), sub.lastIndexOf('、'), sub.lastIndexOf(';'), sub.lastIndexOf(','));
  const cut = lastSep >= Math.floor(maxLen * 0.55) ? sub.slice(0, lastSep) : sub;
  return cut.replace(/[\s,;:.，；、—-]+$/, '').trim();
};

export function sanitizeLlmCandidates(raw: string, fallback: IdeationCandidate[], isMobile: boolean): IdeationCandidate[] | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const s = cleaned.indexOf('{'), e = cleaned.lastIndexOf('}');
  const jsonText = s >= 0 && e > s ? cleaned.slice(s, e + 1) : cleaned;
  let parsed: { candidates?: Array<Partial<IdeationCandidate>> } | null = null;
  try { parsed = JSON.parse(jsonText); } catch { return null; }
  if (!Array.isArray(parsed?.candidates) || parsed.candidates.length < 3) return null;

  const out: IdeationCandidate[] = [];
  for (let i = 0; i < Math.min(5, parsed.candidates.length); i++) {
    const rawItem = parsed.candidates[i] ?? {};
    const fb = fallback[i % fallback.length]!;
    const polarity = rawItem.polarity === 'dark' || rawItem.polarity === 'light' ? rawItem.polarity : fb.polarity;
    const prob = Number.isFinite(Number(rawItem.typicalityProb)) ? Math.max(0.02, Math.min(0.8, Number(rawItem.typicalityProb))) : fb.typicalityProb;
    const bgHex = typeof rawItem.bgHex === 'string' && /^#[0-9a-f]{6}$/i.test(rawItem.bgHex) ? rawItem.bgHex.toLowerCase() : fb.bgHex;
    const primaryHex = typeof rawItem.primaryHex === 'string' && /^#[0-9a-f]{6}$/i.test(rawItem.primaryHex) ? rawItem.primaryHex.toLowerCase() : fb.primaryHex;
    const accentHex = typeof rawItem.accentHex === 'string' && /^#[0-9a-f]{6}$/i.test(rawItem.accentHex) ? rawItem.accentHex.toLowerCase() : fb.accentHex;
    const harmonyIssues = evaluateTokenColorHarmony({ bg: bgHex, primary: primaryHex, accent: accentHex });
    const voice: TypographyVoiceId = rawItem.typographyVoice && VALID_VOICES.has(rawItem.typographyVoice) ? rawItem.typographyVoice : fb.typographyVoice;
    const fontId: DisplayFontId = rawItem.displayFontId && isDisplayFontId(rawItem.displayFontId) ? rawItem.displayFontId : selectDisplayFontForVoice(voice, prob <= 0.18 ? 78 : 50, isMobile);
    const art = rawItem.signatureArtifact;
    const heroValid = rawItem.heroComposition && (isMobile ? VALID_HEROES.has(rawItem.heroComposition) : DESKTOP_VALID_HEROES.has(rawItem.heroComposition));
    out.push({
      id: `v${i + 1}`,
      title: typeof rawItem.title === 'string' && rawItem.title.trim() ? clipCleanText(rawItem.title, 48) : fb.title,
      typicalityProb: Number(prob.toFixed(2)),
      physicalMetaphor: typeof rawItem.physicalMetaphor === 'string' && rawItem.physicalMetaphor.trim() ? clipCleanText(rawItem.physicalMetaphor, 200) : fb.physicalMetaphor,
      polarity,
      primaryHueDeg: Number.isFinite(Number(rawItem.primaryHueDeg)) ? ((Number(rawItem.primaryHueDeg) % 360) + 360) % 360 : fb.primaryHueDeg,
      primaryHex: harmonyIssues.length ? fb.primaryHex : primaryHex,
      bgHex: harmonyIssues.length ? fb.bgHex : bgHex,
      accentHex: harmonyIssues.length ? fb.accentHex : accentHex,
      heroComposition: isMobile ? 'mobile-native-card-stream' : (heroValid ? rawItem.heroComposition! : fb.heroComposition),
      surfaceArchetype: isMobile ? 'tactile-elevated' : (rawItem.surfaceArchetype && VALID_SURFACES.has(rawItem.surfaceArchetype) ? rawItem.surfaceArchetype : fb.surfaceArchetype),
      typographyVoice: voice,
      displayFontId: isMobile && fontId === 'syne' ? 'space-grotesk' : fontId,
      customSpatialConcept: typeof rawItem.customSpatialConcept === 'string' && rawItem.customSpatialConcept.trim() ? clipCleanText(rawItem.customSpatialConcept, 180) : undefined,
      declarative3dScene: rawItem.declarative3dScene && typeof rawItem.declarative3dScene === 'object' && !Array.isArray(rawItem.declarative3dScene) ? rawItem.declarative3dScene : undefined,
      signatureArtifact: art?.name && art?.interactionModel && art?.renderer && VALID_RENDERERS.has(art.renderer)
        ? { name: clipCleanText(String(art.name), 64), interactionModel: clipCleanText(String(art.interactionModel), 140), renderer: art.renderer, webglPreset: art.webglPreset }
        : fb.signatureArtifact,
      rationale: typeof rawItem.rationale === 'string' && rawItem.rationale.trim() ? clipCleanText(rawItem.rationale, 220) : fb.rationale,
    });
  }
  return out;
}

export async function runVerbalizedIdeationPrepass(input: VerbalizedIdeationInput): Promise<{
  session: IdeationSession;
  selectedCandidates: IdeationCandidate[];
  primaryCandidate: IdeationCandidate;
}> {
  const creativity = clampCreativity(input.creativity);
  const count = Math.max(1, Math.min(3, input.count ?? (creativity >= 70 ? 3 : 1)));
  const fallbackCandidates = buildDeterministicQdCandidates({
    projectName: input.projectName,
    requirement: input.requirement,
    isMobile: input.isMobile,
    creativity,
    recentFingerprints: input.recentFingerprints,
  });

  let candidates = fallbackCandidates;
  let source: IdeationSession['source'] = 'deterministic-qd-archive';

  if (input.callJsonLlm) {
    const prompt = [
      'Use Verbalized Sampling (arXiv:2510.01171) to propose 5 ORTHOGONAL UI art direction candidates with typicalityProb summing to ~1.0 (at least 2 bold long-tail options with typicalityProb <= 0.16).',
      'CRAFT DISCIPLINE: Innovate in MATERIAL, LIGHTING, OPTICAL DEPTH, SPATIAL RHYTHM & INTERACTIVE 3D ARTIFACT *within* domain credibility — NEVER invent off-domain gimmicks (e.g. turning fintech/devtools into retro arcades or beige archival paper).',
      `Project: ${input.projectName} | FormFactor: ${input.formFactor} | Creativity: ${creativity}/100${creativity >= 85 ? ' (UNBOUNDED — include customSpatialConcept & optional declarative3dScene JSON!)' : ''}`,
      `Requirement: ${input.requirement.slice(0, 400)}`,
      input.tastePromptBlock ? `User Taste: ${input.tastePromptBlock}` : '',
      input.inspirationAnchorBlock ? `Cross-Domain Inspiration: ${input.inspirationAnchorBlock}` : '',
      'Allowed displayFontId: instrument-serif | space-grotesk | syne | jetbrains-mono | system.',
      'Allowed heroComposition: apple-centered-stage | linear-product-window | editorial-asymmetric-spread | direct-interactive-workbench | swiss-indexed-grid | mobile-native-card-stream.',
      'Allowed surfaceArchetype: hairline-flat | optical-soft-shadow | archival-framed | tactile-elevated.',
      'Allowed signatureArtifact.renderer: dom-interactive | svg-craft | 2d-canvas | webgl-3d.',
      'Allowed webglPreset: constellation-globe | orbital-sculpture | terrain-lattice | kinetic-swarm | polyhedron | particles | beams | liquid | prism | rings | mesh.',
      'Respond ONLY with JSON: { "candidates": [{ "title": "...", "typicalityProb": 0.42, "physicalMetaphor": "...", "polarity": "dark|light", "primaryHueDeg": 210, "primaryHex": "#...", "bgHex": "#...", "accentHex": "#...", "heroComposition": "...", "surfaceArchetype": "...", "typographyVoice": "...", "displayFontId": "...", "customSpatialConcept": "optional unbounded layout concept", "signatureArtifact": { "name": "...", "interactionModel": "...", "renderer": "...", "webglPreset": "..." }, "rationale": "..." }] }',
    ].filter(Boolean).join('\n');
    try {
      const raw = await input.callJsonLlm(prompt);
      const parsed = sanitizeLlmCandidates(raw, fallbackCandidates, input.isMobile);
      if (parsed && parsed.length >= 3) {
        candidates = parsed;
        source = 'llm-verbalized-sampling';
      }
    } catch { /* graceful fallback to deterministic QD archive */ }
  }

  const selectedCandidates = sampleCandidatesByCreativity(candidates, creativity, input.recentFingerprints ?? [], count);
  const primaryCandidate = selectedCandidates[0]!;
  const session: IdeationSession = {
    generatedAt: new Date().toISOString(),
    creativity,
    source,
    candidates,
    selectedIds: selectedCandidates.map((c) => c.id),
    activeSelectedId: primaryCandidate.id,
  };

  if (input.workspacePath) {
    try {
      const outPath = path.join(input.workspacePath, DESIGN_IDEATION_REL);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${JSON.stringify(session, null, 2)}\n`, 'utf8');
    } catch { /* non-fatal */ }
  }
  return { session, selectedCandidates, primaryCandidate };
}

export function loadIdeationSession(workspacePath: string): IdeationSession | null {
  try {
    const abs = path.join(workspacePath, DESIGN_IDEATION_REL);
    if (!fs.existsSync(abs)) return null;
    return JSON.parse(fs.readFileSync(abs, 'utf8')) as IdeationSession;
  } catch { return null; }
}

export function formatIdeationContractForPrompt(candidate: IdeationCandidate | null | undefined, creativity: number): string {
  if (!candidate) return '';
  const font = DISPLAY_FONT_CATALOG[candidate.displayFontId]?.familyName ?? 'System Default';
  const tailTag = candidate.typicalityProb <= 0.18 ? 'long-tail' : candidate.typicalityProb <= 0.36 ? 'mid-band' : 'head';
  const rendererHint = candidate.signatureArtifact.renderer === 'webgl-3d' && candidate.signatureArtifact.webglPreset
    ? `webgl:${candidate.signatureArtifact.webglPreset}`
    : candidate.signatureArtifact.renderer;
  const spatialExtra = creativity >= 85 && candidate.customSpatialConcept ? ` Custom Spatial: ${candidate.customSpatialConcept}.` : '';
  return `IDEATION (${tailTag} p=${candidate.typicalityProb.toFixed(2)}, c=${creativity}): "${candidate.title}" — ${candidate.physicalMetaphor}. Font \`data-ff-display-font="${candidate.displayFontId}"\` (${font}). Signature Artifact: ${candidate.signatureArtifact.name} [${rendererHint}] (${candidate.signatureArtifact.interactionModel}).${spatialExtra}`.slice(0, 380);
}
