import fs from 'node:fs';
import path from 'node:path';

export const DESIGN_BRIEF_JSON_REL = '.pipeline/design-brief.json';

export type TrustTier = 'high-trust' | 'standard' | 'expressive';
export type UsageMode = 'showcase' | 'hybrid' | 'workbench';
export type PlatformBucket = 'web' | 'miniprogram' | 'app' | 'desktop';

export type AestheticTraitId =
  | 'svg-micro-noise'
  | 'specular-rim-1px'
  | 'ambient-tinted-shadow'
  | 'tri-font-pairing'
  | 'tabular-numerals'
  | 'architectural-crosshairs'
  | 'editorial-asymmetry'
  | 'icon-demotion-glyphs';

export interface AestheticTraitSpec {
  id: AestheticTraitId;
  name: string;
  cssHint: string;
  excludes: readonly AestheticTraitId[];
  bannedInWorkbench?: boolean;
  bannedInHighTrust?: boolean;
  bannedInRoundedSurface?: boolean;
}

export interface PlatformAdapterSpec {
  platform: PlatformBucket;
  label: string;
  allowWebgl3d: boolean;
  allowScrollParallax: boolean;
  allowHoverPatterns: boolean;
  allowMarketingHero: boolean;
  allowBackgroundImages: boolean;
  preferredDialogStyle: 'modal-or-drawer' | 'bottom-sheet' | 'native-sheet-or-popover';
  minTouchTargetPx: number | null;
  baseBodyPx: string;
  maxTransitionMs: number;
  maxHeavy3dCanvases: number;
  maxInfiniteLoops: number;
  bannedTraits: AestheticTraitId[];
  mandatoryNativePatterns: string[];
  nativeSourceHint: string;
}

export function resolvePlatformBucket(formFactor?: string): PlatformBucket {
  const ff = (formFactor ?? '').toLowerCase();
  if (ff === 'miniprogram') return 'miniprogram';
  if (ff === 'desktop') return 'desktop';
  if (
    ff === 'mobile-cross' ||
    ff === 'hybrid-mobile' ||
    ff === 'native-ios' ||
    ff === 'native-android'
  ) {
    return 'app';
  }
  return 'web';
}

export function resolvePlatformAdapter(formFactor?: string, requirement = ''): PlatformAdapterSpec {
  const platform = resolvePlatformBucket(formFactor);
  const ff = (formFactor ?? '').toLowerCase();
  const req = requirement.toLowerCase();

  if (platform === 'miniprogram') {
    return {
      platform: 'miniprogram',
      label: '小程序端（微信 / 支付宝 / 抖音）',
      allowWebgl3d: false,
      allowScrollParallax: false,
      allowHoverPatterns: false,
      allowMarketingHero: false,
      allowBackgroundImages: false,
      preferredDialogStyle: 'bottom-sheet',
      minTouchTargetPx: 44,
      baseBodyPx: '14px / 28rpx',
      maxTransitionMs: 200,
      maxHeavy3dCanvases: 0,
      maxInfiniteLoops: 1,
      bannedTraits: [
        'svg-micro-noise',
        'editorial-asymmetry',
        'tri-font-pairing',
        'icon-demotion-glyphs',
        'architectural-crosshairs',
      ],
      mandatoryNativePatterns: [
        'Top capsule clearance (MenuButtonBoundingClientRect / padding-right: 104px)',
        'Fixed/flex-bottom TabBar with env(safe-area-inset-bottom)',
        '3-step short task path & native bottom-sheet drawers (no PC-grade multi-col forms)',
        '2MB main package budget (subPackages + OSS/CDN WebP in S4 production)',
      ],
      nativeSourceHint: 'Keep S4 mini-program main package <= 2MB, use WXS/CSS transform transitions, avoid window/document/hover.',
    };
  }

  if (platform === 'app') {
    const explicit3dViewer = /3d\s*查看器|3d\s*模型预览|\bar\b|webgl\s*viewer/i.test(req);
    const minTouch = ff === 'native-android' ? 48 : 44;
    return {
      platform: 'app',
      label: ff === 'native-android' ? '原生 Android App (Material 3)' : ff === 'native-ios' ? '原生 iOS App (Apple HIG)' : '移动端 App (iOS / Android)',
      allowWebgl3d: explicit3dViewer,
      allowScrollParallax: false,
      allowHoverPatterns: false,
      allowMarketingHero: false,
      allowBackgroundImages: true,
      preferredDialogStyle: 'bottom-sheet',
      minTouchTargetPx: minTouch,
      baseBodyPx: '14–15px',
      maxTransitionMs: 280,
      maxHeavy3dCanvases: explicit3dViewer ? 1 : 0,
      maxInfiniteLoops: 1,
      bannedTraits: [
        'svg-micro-noise',
        'editorial-asymmetry',
        'tri-font-pairing',
        'architectural-crosshairs',
      ],
      mandatoryNativePatterns: [
        'One-handed bottom thumb hot-zone for primary actions',
        'Bottom Sheet drawers ([data-ff-spring-sheet]) instead of centered web modals',
        `Touch targets >= ${minTouch}×${minTouch}${ff === 'native-android' ? 'dp' : 'pt'}`,
        'Spring transitions + Safe Area insets (no fake OS status bar/Island/home bar)',
      ],
      nativeSourceHint: 'Wire native Haptics in S4 source: expo-haptics (Expo RN), .sensoryFeedback (SwiftUI), HapticFeedback.lightImpact() (Flutter/Compose).',
    };
  }

  if (platform === 'desktop') {
    const explicitCad3d = /cad|3d\s*建模|3d\s*编辑器|3d\s*渲染器|mesh\s*viewer/i.test(req);
    return {
      platform: 'desktop',
      label: '桌面客户端 (macOS / Windows · Linear / Raycast 精密感)',
      allowWebgl3d: explicitCad3d,
      allowScrollParallax: false,
      allowHoverPatterns: true,
      allowMarketingHero: false,
      allowBackgroundImages: false,
      preferredDialogStyle: 'native-sheet-or-popover',
      minTouchTargetPx: null,
      baseBodyPx: '13.5px',
      maxTransitionMs: 150,
      maxHeavy3dCanvases: explicitCad3d ? 1 : 0,
      maxInfiniteLoops: 1,
      bannedTraits: [
        'svg-micro-noise',
        'editorial-asymmetry',
        'tri-font-pairing',
        'icon-demotion-glyphs',
      ],
      mandatoryNativePatterns: [
        'Immersive native-feel titlebar + multi-pane 1px hairline workspace (1024×680 to widescreen)',
        'Keyboard-first UX: ⌘K Command Palette ([data-ff-cmdk]), .ff-kbd shortcut hints, and context menu',
        'Dense precision typography (13–14px body, 20–36px H1, zero marketing Hero bloat)',
        'Instant <=150ms feedback with ZERO entrance displacement or scroll parallax',
      ],
      nativeSourceHint: 'Wire native OS titlebar, keyboard shortcuts, and context menu in S4 Tauri/Electron source.',
    };
  }

  return {
    platform: 'web',
    label: 'Web 端（官网 / SaaS / 响应式）',
    allowWebgl3d: true,
    allowScrollParallax: true,
    allowHoverPatterns: true,
    allowMarketingHero: true,
    allowBackgroundImages: true,
    preferredDialogStyle: 'modal-or-drawer',
    minTouchTargetPx: null,
    baseBodyPx: '15px',
    maxTransitionMs: 400,
    maxHeavy3dCanvases: 1,
    maxInfiniteLoops: 3,
    bannedTraits: [],
    mandatoryNativePatterns: [
      'Facade zone releases ~70% style DNA; workbench zone demotes to crisp efficiency',
      'Full-bleed responsive desktop (1280px+) collapsing cleanly to 390px mobile',
      'Keyboard focus-visible + WCAG AA >= 4.5:1 contrast',
    ],
    nativeSourceHint: 'Strict HTTP CSP, zero external CDN links, GPU-composited transform/opacity only.',
  };
}

export const AESTHETIC_TRAITS: readonly AestheticTraitSpec[] = [
  {
    id: 'svg-micro-noise',
    name: '全局微噪点肌理 (SVG Micro-Noise)',
    cssHint: 'Subtle <=3% SVG feTurbulence film grain overlay on backdrop only (pointer-events:none)',
    excludes: [],
    bannedInWorkbench: true,
    bannedInHighTrust: true,
  },
  {
    id: 'specular-rim-1px',
    name: '受光面 1px 内高光 (Specular Rim)',
    cssHint: 'Crisp inset 0 1px 0 specular rim on elevated surfaces and key buttons',
    excludes: [],
  },
  {
    id: 'ambient-tinted-shadow',
    name: '环境色多层柔和阴影 (Ambient Tinted Shadow)',
    cssHint: 'Multi-layer low-alpha shadows tinted subtly toward primary hue (no flat pure-black drop shadows)',
    excludes: ['architectural-crosshairs'],
  },
  {
    id: 'tri-font-pairing',
    name: '三字体层级混排 (Tri-Font Pairing)',
    cssHint: 'Display font for H1 + clean sans body + tabular monospace for indices/metrics (offline stacks only)',
    excludes: [],
    bannedInWorkbench: true,
  },
  {
    id: 'tabular-numerals',
    name: '等宽对齐数字 (Tabular Numerals)',
    cssHint: 'font-variant-numeric: tabular-nums on all KPIs, prices, percentages, and table figures',
    excludes: [],
  },
  {
    id: 'architectural-crosshairs',
    name: '建筑准星与 0px 直角线 (Architectural Crosshairs)',
    cssHint: '1px crisp grid hairlines with understated + corner markers at major section intersections',
    excludes: ['ambient-tinted-shadow'],
    bannedInRoundedSurface: true,
  },
  {
    id: 'editorial-asymmetry',
    name: '刊物级刻意破格留白 (Editorial Asymmetry)',
    cssHint: 'Asymmetric 62/38 or offset split stage with generous breathing margins',
    excludes: [],
    bannedInWorkbench: true,
    bannedInHighTrust: true,
  },
  {
    id: 'icon-demotion-glyphs',
    name: '符号降维索引 (Glyph Index Demotion)',
    cssHint: 'Minimal typographic glyphs (↗ / ✦ / [01]) in place of decorative filler icons',
    excludes: [],
    bannedInWorkbench: true,
    bannedInHighTrust: true,
  },
];

const TRAIT_MAP = new Map<AestheticTraitId, AestheticTraitSpec>(AESTHETIC_TRAITS.map((tr) => [tr.id, tr]));

export interface AestheticTraitSelectionInput {
  requirement: string;
  designNotes?: string | null;
  formFactor?: string;
  creativity: number;
  surfaceArchetype?: string;
  heroComposition?: string;
}

export interface ZoneDemotionRules {
  facadeRule: string;
  workbenchRule: string;
}

export interface AestheticTraitSelection {
  trustTier: TrustTier;
  usageMode: UsageMode;
  platformAdapter: PlatformAdapterSpec;
  activeTraits: AestheticTraitSpec[];
  bannedTraitIds: AestheticTraitId[];
  zoneDemotion: ZoneDemotionRules;
  firstScreenRule: string;
  promptBlock: string;
}

export interface FrozenDesignBrief {
  version: 1;
  frozenAt: string;
  projectName: string;
  formFactor: string;
  creativity: number;
  trustTier: TrustTier;
  usageMode: UsageMode;
  polarity: 'dark' | 'light';
  palette: {
    bg: string;
    primary: string;
    accent: string;
  };
  editorialRecipeId: string;
  choreographySignature: string;
  recommendedShader: string;
  activeTraitIds: AestheticTraitId[];
  bannedTraitIds: AestheticTraitId[];
  zoneDemotion: ZoneDemotionRules;
  firstScreenRule: string;
  motionBudget: {
    maxHeavy3dCanvases: number;
    maxInfiniteLoops: number;
    maxEntranceDisplacementPx: number;
    workbenchMicroMsMax: number;
  };
  generatedAssetPaths: string[];
  brandDna?: {
    polarity: 'dark' | 'light';
    palette: { bg: string; primary: string; accent: string };
    editorialRecipeId: string;
    activeTraitIds: AestheticTraitId[];
    firstScreenRule: string;
  };
  platformAdapter?: PlatformAdapterSpec;
}

export function resolveAestheticTraitSelection(input: AestheticTraitSelectionInput): AestheticTraitSelection {
  const platformAdapter = resolvePlatformAdapter(input.formFactor, input.requirement);
  const text = `${input.requirement}\n${input.designNotes ?? ''}`.toLowerCase();
  const isHighTrust = /金融|银行|证券|基金|交易|支付|清算|托管|医保|医疗|医院|政务|审计|合规|司法|bank|finance|fintech|medical|health|clinic|gov|compliance|audit/i.test(text);
  const isExpressive = !isHighTrust && /时尚|潮牌|艺术|画廊|音乐|香氛|设计工作室|独立刊物|游戏|创意|fashion|art|gallery|music|perfume|studio|zine|editorial|creative|game/i.test(text);
  const trustTier: TrustTier = isHighTrust ? 'high-trust' : isExpressive ? 'expressive' : 'standard';

  const hasExplicitShowcase = /官网|落地页|品牌首页|宣传页|画册|展厅|发布页|landing|showcase|homepage|portfolio|monograph/i.test(text);
  const isWorkbench = /后台|管理系统|工作台|编辑器|看板|erp|oa|crm|审批|工单|报表|监控|运维|对账|表格|表单|admin|backoffice|dashboard|workbench|editor|console|table/i.test(text)
    && !hasExplicitShowcase;
  const usageMode: UsageMode = isWorkbench ? 'workbench' : hasExplicitShowcase ? 'showcase' : 'hybrid';

  const isRoundedSurface = input.surfaceArchetype === 'tactile-elevated' || input.surfaceArchetype === 'optical-soft-shadow';

  const bannedSet = new Set<AestheticTraitId>(platformAdapter.bannedTraits);
  for (const trait of AESTHETIC_TRAITS) {
    if (usageMode === 'workbench' && trait.bannedInWorkbench) bannedSet.add(trait.id);
    if (trustTier === 'high-trust' && trait.bannedInHighTrust) bannedSet.add(trait.id);
    if (isRoundedSurface && trait.bannedInRoundedSurface) bannedSet.add(trait.id);
  }

  const isPrecisionPlatform = platformAdapter.platform === 'desktop' || platformAdapter.platform === 'miniprogram';
  let priorityOrder: AestheticTraitId[];
  if (isPrecisionPlatform || usageMode === 'workbench' || trustTier === 'high-trust') {
    priorityOrder = isRoundedSurface
      ? ['tabular-numerals', 'specular-rim-1px', 'ambient-tinted-shadow', 'tri-font-pairing']
      : ['tabular-numerals', 'specular-rim-1px', 'architectural-crosshairs', 'ambient-tinted-shadow', 'tri-font-pairing'];
  } else if (trustTier === 'expressive' || input.creativity >= 70) {
    priorityOrder = isRoundedSurface
      ? ['editorial-asymmetry', 'tri-font-pairing', 'specular-rim-1px', 'svg-micro-noise', 'icon-demotion-glyphs', 'ambient-tinted-shadow', 'tabular-numerals']
      : input.heroComposition === 'swiss-indexed-grid'
        ? ['architectural-crosshairs', 'tri-font-pairing', 'editorial-asymmetry', 'icon-demotion-glyphs', 'svg-micro-noise', 'tabular-numerals', 'specular-rim-1px']
        : ['editorial-asymmetry', 'svg-micro-noise', 'icon-demotion-glyphs', 'tri-font-pairing', 'specular-rim-1px', 'ambient-tinted-shadow', 'tabular-numerals'];
  } else {
    priorityOrder = isRoundedSurface
      ? ['specular-rim-1px', 'tabular-numerals', 'ambient-tinted-shadow', 'tri-font-pairing']
      : ['specular-rim-1px', 'tabular-numerals', 'architectural-crosshairs', 'ambient-tinted-shadow', 'tri-font-pairing'];
  }

  const targetCount = (isPrecisionPlatform || usageMode === 'workbench' || trustTier === 'high-trust') ? 2 : 3;
  const activeTraits: AestheticTraitSpec[] = [];
  const activeIds = new Set<AestheticTraitId>();

  for (const id of priorityOrder) {
    if (activeTraits.length >= targetCount) break;
    if (bannedSet.has(id)) continue;
    const spec = TRAIT_MAP.get(id);
    if (!spec) continue;
    const conflicts = spec.excludes.some((ex) => activeIds.has(ex))
      || activeTraits.some((chosen) => chosen.excludes.includes(id));
    if (conflicts) continue;
    activeTraits.push(spec);
    activeIds.add(id);
  }

  if (activeTraits.length < 2) {
    for (const fallbackId of ['tabular-numerals', 'specular-rim-1px'] as AestheticTraitId[]) {
      if (activeTraits.length >= 2) break;
      if (activeIds.has(fallbackId)) continue;
      const spec = TRAIT_MAP.get(fallbackId);
      if (spec) {
        activeTraits.push(spec);
        activeIds.add(fallbackId);
      }
    }
  }

  const bannedTraitIds = [...bannedSet];
  const zoneDemotion: ZoneDemotionRules = !platformAdapter.allowMarketingHero
    ? {
        facadeRule: `Native ${platformAdapter.platform} entry screen: open directly into the core task/list/workspace with zero marketing Hero bloat.`,
        workbenchRule: `Native density & motion ceiling: body ${platformAdapter.baseBodyPx}, transitions <=${platformAdapter.maxTransitionMs}ms, ${platformAdapter.preferredDialogStyle} overlays, ${platformAdapter.nativeSourceHint}`,
      }
    : {
        facadeRule: (trustTier === 'high-trust' || usageMode === 'workbench')
          ? 'Facade (Hero / Empty-state / Onboarding): keep <=30% expressive styling, prioritize clarity and trust.'
          : 'Facade (Hero / Empty-state / Onboarding): release ~70% style DNA and one signature visual memory point.',
        workbenchRule: 'Workbench (Tables / Forms / Filters / Lists): keep ONLY color tokens + typography scale (tabular-nums). ZERO background images, ZERO entrance displacement animations, CSS micro-interactions <=200ms.',
      };
  const firstScreenRule = '3-Second Rule: The single highest-priority Primary Action CTA MUST remain above the fold at highest visual weight — NEVER pushed out of the initial viewport by 3D stages or oversized hero art.';

  const promptBlock = [
    `**PLATFORM ADAPTER (${platformAdapter.label})**: dialog=\`${platformAdapter.preferredDialogStyle}\`, body=\`${platformAdapter.baseBodyPx}\`, maxMs=\`${platformAdapter.maxTransitionMs}\`, 3d=\`${platformAdapter.allowWebgl3d}\`, parallax=\`${platformAdapter.allowScrollParallax}\`, hover=\`${platformAdapter.allowHoverPatterns}\`; patterns: ${platformAdapter.mandatoryNativePatterns.slice(0, 3).join('; ')}.`,
    `**TRUST/MODE**: \`${trustTier}\`/\`${usageMode}\`.`,
    `**ATOMIC TRAIT QUOTA (${activeTraits.length}/3 max)**: ${activeTraits.map((t) => `\`${t.id}\``).join(', ')}${bannedTraitIds.length ? ` | BANNED: ${bannedTraitIds.map((id) => `\`${id}\``).join(', ')}` : ''}.`,
    `**ZONE DEMOTION**: ${!platformAdapter.allowMarketingHero ? `Direct native ${platformAdapter.platform} entry (no hero bloat); ${platformAdapter.preferredDialogStyle}, <=${platformAdapter.maxTransitionMs}ms.` : `Facade <=${trustTier === 'high-trust' || usageMode === 'workbench' ? '30%' : '70%'} style; Workbench tokens+tabular-nums ONLY (0 bg-img, 0 entrance anim, <=200ms).`}`,
    '**3-Second Rule**: Primary CTA stays above fold at top visual weight.',
  ].join(' ');

  return {
    trustTier,
    usageMode,
    platformAdapter,
    activeTraits,
    bannedTraitIds,
    zoneDemotion,
    firstScreenRule,
    promptBlock,
  };
}

export function writeFrozenDesignBrief(workspacePath: string, brief: FrozenDesignBrief): string {
  const abs = path.join(workspacePath, DESIGN_BRIEF_JSON_REL);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, `${JSON.stringify(brief, null, 2)}\n`, 'utf8');
  return DESIGN_BRIEF_JSON_REL;
}

export function readFrozenDesignBrief(workspacePath: string): FrozenDesignBrief | null {
  const abs = path.join(workspacePath, DESIGN_BRIEF_JSON_REL);
  if (!fs.existsSync(abs)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf8')) as FrozenDesignBrief;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.activeTraitIds)) return null;
    return parsed;
  } catch {
    return null;
  }
}
