/**
 * Three-Layer Multi-Terminal Semantic Typography Token Engine.
 * Zero `node:*` imports — shared across S2 briefs, design tokens, Figma export,
 * prototype sandbox, and Playwright typography verification gates.
 *
 * Architecture:
 *   Layer 1 (Primitive): Host OS native font stacks + numeric/mono stacks + base unit rules
 *   Layer 2 (Semantic):  --ff-text-{display,h1,h2,h3,body,input,small,caption}, --ff-font-{sans,heading,mono,numeric}
 *   Layer 3 (Terminal):  Per-terminal clamp() / Dynamic Type (--ff-font-scale) / 750rpx mapping & S2 audit bounds
 */
import type { TerminalFormFactor } from './terminal-standards.js';

export interface TerminalTypographyAuditBounds {
  h1MinPx: number;
  h1MaxPx: number;
  h2MaxPx: number;
  bodyMinPx: number;
  bodyMaxPx: number;
  inputMinPx: number;
}

export interface TerminalTypographySpec {
  formFactor: TerminalFormFactor;
  label: string;
  nativeUnit: 'rem/px' | 'px' | 'pt' | 'sp' | 'dp/pt' | 'rpx';
  allowEditorialSerif: boolean;
  fonts: {
    sans: string;
    heading: string;
    mono: string;
    numeric: string;
  };
  scale: {
    display: string;
    h1: string;
    h2: string;
    h3: string;
    body: string;
    input: string;
    small: string;
    caption: string;
  };
  rpxScale?: Record<'nav' | 'display' | 'h1' | 'h2' | 'h3' | 'body' | 'input' | 'small' | 'caption', string>;
  lineHeightHeading: string;
  lineHeightBody: string;
  trackingHeading: string;
  auditBounds: TerminalTypographyAuditBounds;
  rationale: string;
}

const WEB_SPEC: TerminalTypographySpec = {
  formFactor: 'web',
  label: 'Web / 响应式桌面端',
  nativeUnit: 'rem/px',
  allowEditorialSerif: true,
  fonts: {
    sans: 'Inter, -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "HarmonyOS Sans SC", "Noto Sans CJK SC", "Microsoft YaHei UI", system-ui, sans-serif',
    heading: 'Inter, -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "HarmonyOS Sans SC", sans-serif',
    mono: 'ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, Consolas, monospace',
    numeric: 'Inter, "SF Pro Display", -apple-system, ui-monospace, sans-serif',
  },
  scale: {
    display: 'clamp(2.1rem, 3.6vw, 3.25rem)',
    h1: 'clamp(1.85rem, 3.2vw, 2.85rem)',
    h2: 'clamp(1.45rem, 2.2vw, 2rem)',
    h3: '1.125rem',
    body: '0.9375rem',
    input: '0.9375rem',
    small: '0.8125rem',
    caption: '0.75rem',
  },
  lineHeightHeading: '1.24',
  lineHeightBody: '1.65',
  trackingHeading: '-0.022em',
  auditBounds: { h1MinPx: 22, h1MaxPx: 64, h2MaxPx: 44, bodyMinPx: 12, bodyMaxPx: 22, inputMinPx: 13 },
  rationale: '桌面与响应式 Web 采用 clamp() 流体字阶与可选编辑衬线/等宽表达，严格遵守离线零外链 CDN 与 tabular-nums 等宽数字。',
};

const DESKTOP_SPEC: TerminalTypographySpec = {
  formFactor: 'desktop',
  label: '桌面客户端 (Electron / Tauri)',
  nativeUnit: 'px',
  allowEditorialSerif: false,
  fonts: {
    sans: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif',
    heading: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif',
    mono: 'ui-monospace, SFMono-Regular, "Cascadia Mono", Consolas, monospace',
    numeric: '-apple-system, "SF Pro Text", "Segoe UI Variable Text", ui-monospace, sans-serif',
  },
  scale: {
    display: 'calc(26px * var(--ff-font-scale, 1))',
    h1: 'calc(22px * var(--ff-font-scale, 1))',
    h2: 'calc(17px * var(--ff-font-scale, 1))',
    h3: 'calc(14.5px * var(--ff-font-scale, 1))',
    body: 'calc(13.5px * var(--ff-font-scale, 1))',
    input: 'calc(13.5px * var(--ff-font-scale, 1))',
    small: 'calc(12px * var(--ff-font-scale, 1))',
    caption: 'calc(11px * var(--ff-font-scale, 1))',
  },
  lineHeightHeading: '1.28',
  lineHeightBody: '1.52',
  trackingHeading: '-0.015em',
  auditBounds: { h1MinPx: 16, h1MaxPx: 38, h2MaxPx: 28, bodyMinPx: 12, bodyMaxPx: 18, inputMinPx: 12 },
  rationale: '桌面工具窗口信息密度高，优先适配 macOS SF Pro 与 Windows Segoe UI Variable 系统字体，避免营销站巨型标题。',
};

const IOS_SPEC: TerminalTypographySpec = {
  formFactor: 'native-ios',
  label: '原生 iOS (Apple HIG Dynamic Type)',
  nativeUnit: 'pt',
  allowEditorialSerif: false,
  fonts: {
    sans: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif',
    heading: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", sans-serif',
    mono: '"SF Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
    numeric: '"SF Pro Display", -apple-system, ui-monospace, sans-serif',
  },
  scale: {
    display: 'calc(24px * var(--ff-font-scale, 1))',
    h1: 'calc(20px * var(--ff-font-scale, 1))',
    h2: 'calc(17px * var(--ff-font-scale, 1))',
    h3: 'calc(15px * var(--ff-font-scale, 1))',
    body: 'calc(14px * var(--ff-font-scale, 1))',
    input: '16px',
    small: 'calc(12px * var(--ff-font-scale, 1))',
    caption: 'calc(11px * var(--ff-font-scale, 1))',
  },
  lineHeightHeading: '1.22',
  lineHeightBody: '1.48',
  trackingHeading: '-0.02em',
  auditBounds: { h1MinPx: 16, h1MaxPx: 26, h2MaxPx: 20, bodyMinPx: 12, bodyMaxPx: 16, inputMinPx: 16 },
  rationale: '遵循 Apple HIG（SF Pro + PingFang SC）与 Dynamic Type 缩放因子，强制输入框 >= 16px 杜绝 iOS WebKit 自动放大抖动。',
};

const ANDROID_SPEC: TerminalTypographySpec = {
  formFactor: 'native-android',
  label: '原生 Android (Material 3 Type Scale)',
  nativeUnit: 'sp',
  allowEditorialSerif: false,
  fonts: {
    sans: 'Roboto, "Noto Sans CJK SC", "MiSans", "HarmonyOS Sans SC", sans-serif',
    heading: 'Roboto, "Noto Sans CJK SC", "MiSans", sans-serif',
    mono: '"Roboto Mono", ui-monospace, monospace',
    numeric: 'Roboto, "MiSans", ui-monospace, sans-serif',
  },
  scale: {
    display: 'calc(24px * var(--ff-font-scale, 1))',
    h1: 'calc(20px * var(--ff-font-scale, 1))',
    h2: 'calc(17px * var(--ff-font-scale, 1))',
    h3: 'calc(15px * var(--ff-font-scale, 1))',
    body: 'calc(14px * var(--ff-font-scale, 1))',
    input: '15px',
    small: 'calc(12px * var(--ff-font-scale, 1))',
    caption: 'calc(11px * var(--ff-font-scale, 1))',
  },
  lineHeightHeading: '1.26',
  lineHeightBody: '1.5',
  trackingHeading: '0em',
  auditBounds: { h1MinPx: 16, h1MaxPx: 26, h2MaxPx: 20, bodyMinPx: 12, bodyMaxPx: 16, inputMinPx: 14 },
  rationale: '遵循 Material 3 sp 缩放体系（Roboto + Noto Sans CJK SC / MiSans），保持清爽可读与宽屏不失衡。',
};

const MOBILE_CROSS_SPEC: TerminalTypographySpec = {
  formFactor: 'mobile-cross',
  label: '跨端移动 App (Expo RN / Flutter)',
  nativeUnit: 'dp/pt',
  allowEditorialSerif: false,
  fonts: {
    sans: '-apple-system, BlinkMacSystemFont, "SF Pro Text", Roboto, "PingFang SC", "Noto Sans CJK SC", sans-serif',
    heading: '-apple-system, BlinkMacSystemFont, "SF Pro Display", Roboto, "PingFang SC", sans-serif',
    mono: 'ui-monospace, SFMono-Regular, "Roboto Mono", Menlo, monospace',
    numeric: '"SF Pro Display", Roboto, -apple-system, ui-monospace, sans-serif',
  },
  scale: {
    display: 'calc(24px * var(--ff-font-scale, 1))',
    h1: 'calc(20px * var(--ff-font-scale, 1))',
    h2: 'calc(17px * var(--ff-font-scale, 1))',
    h3: 'calc(15px * var(--ff-font-scale, 1))',
    body: 'calc(14px * var(--ff-font-scale, 1))',
    input: '16px',
    small: 'calc(12px * var(--ff-font-scale, 1))',
    caption: 'calc(11px * var(--ff-font-scale, 1))',
  },
  lineHeightHeading: '1.25',
  lineHeightBody: '1.48',
  trackingHeading: '-0.018em',
  auditBounds: { h1MinPx: 16, h1MaxPx: 26, h2MaxPx: 20, bodyMinPx: 12, bodyMaxPx: 16, inputMinPx: 16 },
  rationale: '跨端 iOS/Android 移动 App 统一采用宿主系统无衬线双栈与 --ff-font-scale 缩放倍率，并强制输入框 >= 16px。',
};

const MINIPROGRAM_SPEC: TerminalTypographySpec = {
  formFactor: 'miniprogram',
  label: '小程序端 (750rpx · 微信/支付宝/抖音)',
  nativeUnit: 'rpx',
  allowEditorialSerif: false,
  fonts: {
    sans: '-apple-system-font, "Helvetica Neue", "PingFang SC", "MiSans", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
    heading: '-apple-system-font, "Helvetica Neue", "PingFang SC", "MiSans", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    numeric: '"DIN Alternate", "WeChat Sans Std", "SF Pro Display", -apple-system, ui-monospace, sans-serif',
  },
  scale: {
    display: 'calc(22px * var(--ff-font-scale, 1))',
    h1: 'calc(18px * var(--ff-font-scale, 1))',
    h2: 'calc(16px * var(--ff-font-scale, 1))',
    h3: 'calc(15px * var(--ff-font-scale, 1))',
    body: 'calc(14px * var(--ff-font-scale, 1))',
    input: '16px',
    small: 'calc(12px * var(--ff-font-scale, 1))',
    caption: 'calc(11px * var(--ff-font-scale, 1))',
  },
  rpxScale: {
    nav: '34rpx',
    display: '44rpx',
    h1: '36rpx',
    h2: '32rpx',
    h3: '30rpx',
    body: '28rpx',
    input: '32rpx',
    small: '24rpx',
    caption: '22rpx',
  },
  lineHeightHeading: '1.3',
  lineHeightBody: '1.5',
  trackingHeading: '-0.01em',
  auditBounds: { h1MinPx: 15, h1MaxPx: 24, h2MaxPx: 19, bodyMinPx: 12, bodyMaxPx: 15.5, inputMinPx: 16 },
  rationale: '小程序受 2MB 主包限制禁嵌重型字体文件，采用微信宿主字体栈 + DIN Alternate/WeChat Sans Std 金额数字栈，并输出 750rpx 双单位映射。',
};

export const TERMINAL_TYPOGRAPHY_SPECS: Record<TerminalFormFactor, TerminalTypographySpec> = {
  web: WEB_SPEC,
  api: { ...WEB_SPEC, formFactor: 'api' },
  desktop: DESKTOP_SPEC,
  'native-ios': IOS_SPEC,
  'native-android': ANDROID_SPEC,
  'mobile-cross': MOBILE_CROSS_SPEC,
  'hybrid-mobile': { ...MOBILE_CROSS_SPEC, formFactor: 'hybrid-mobile', label: '混合开发 App (Capacitor / WebView Hybrid)' },
  miniprogram: MINIPROGRAM_SPEC,
};

export const getTerminalTypographySpec = (formFactor: TerminalFormFactor): TerminalTypographySpec =>
  TERMINAL_TYPOGRAPHY_SPECS[formFactor] ?? WEB_SPEC;

export function resolveTerminalFontTokens(
  tokens: { fontFamily?: string; headingFontFamily?: string },
  formFactor: TerminalFormFactor
): { fontFamily: string; headingFontFamily: string; monoFontFamily: string; numericFontFamily: string } {
  const spec = getTerminalTypographySpec(formFactor);
  if (formFactor === 'web' || formFactor === 'api') {
    return {
      fontFamily: tokens.fontFamily?.trim() || spec.fonts.sans,
      headingFontFamily: tokens.headingFontFamily?.trim() || spec.fonts.heading,
      monoFontFamily: spec.fonts.mono,
      numericFontFamily: spec.fonts.numeric,
    };
  }
  return {
    fontFamily: spec.fonts.sans,
    headingFontFamily: spec.fonts.heading,
    monoFontFamily: spec.fonts.mono,
    numericFontFamily: spec.fonts.numeric,
  };
}

export function buildTerminalTypographyCssVars(
  formFactor: TerminalFormFactor,
  tokens?: { fontFamily?: string; headingFontFamily?: string }
): string {
  const spec = getTerminalTypographySpec(formFactor);
  const f = resolveTerminalFontTokens(tokens ?? {}, formFactor);
  return [
    `  --ff-font-scale: 1;`,
    `  --ff-font-body: ${f.fontFamily};`,
    `  --ff-font-sans: ${f.fontFamily};`,
    `  --ff-font-heading: ${f.headingFontFamily};`,
    `  --ff-font-mono: ${f.monoFontFamily};`,
    `  --ff-font-numeric: ${f.numericFontFamily};`,
    `  --ff-text-display: ${spec.scale.display};`,
    `  --ff-text-h1: ${spec.scale.h1};`,
    `  --ff-text-h2: ${spec.scale.h2};`,
    `  --ff-text-h3: ${spec.scale.h3};`,
    `  --ff-text-body: ${spec.scale.body};`,
    `  --ff-text-input: ${spec.scale.input};`,
    `  --ff-text-small: ${spec.scale.small};`,
    `  --ff-text-caption: ${spec.scale.caption};`,
    `  --ff-leading-heading: ${spec.lineHeightHeading};`,
    `  --ff-leading-body: ${spec.lineHeightBody};`,
    `  --ff-tracking-heading: ${spec.trackingHeading};`,
  ].join('\n');
}

export function formatTerminalTypographyDirective(formFactor: TerminalFormFactor, webVoiceDesc?: string): string {
  const spec = getTerminalTypographySpec(formFactor);
  if (formFactor === 'web' || formFactor === 'api') {
    return `${webVoiceDesc ?? spec.rationale} — consume semantic tokens \`var(--ff-text-display/h1/h2/body/small)\`, CJK H1 \`line-height: 1.22–1.28\`, \`font-variant-numeric: tabular-nums\` on KPIs, ZERO external Google Fonts CDN.`;
  }
  const rpxNote = spec.rpxScale
    ? ` | WXSS \`750rpx\` map: nav=\`${spec.rpxScale.nav}\`, H1=\`${spec.rpxScale.h1}\`, H2=\`${spec.rpxScale.h2}\`, body=\`${spec.rpxScale.body}\`, input=\`${spec.rpxScale.input}\`, small=\`${spec.rpxScale.small}\``
    : '';
  return `[${spec.label} · unit=${spec.nativeUnit}] Host stack \`${spec.fonts.sans}\` + numeric \`${spec.fonts.numeric}\` (\`tabular-nums\`). Scale: H1 \`${spec.auditBounds.h1MinPx}–${spec.auditBounds.h1MaxPx}px\` (\`var(--ff-text-h1)\`), H2 \`<= ${spec.auditBounds.h2MaxPx}px\`, Body \`${spec.auditBounds.bodyMinPx}–${spec.auditBounds.bodyMaxPx}px\`, Input \`>= ${spec.auditBounds.inputMinPx}px\`${spec.auditBounds.inputMinPx >= 16 ? ' (prevents iOS WebKit auto-zoom)' : ''}${rpxNote}. ZERO Web billboard >=28px headings, keep mobile page gutter 12–16px / card padding 12–16px / card radius 12–16px, ZERO Web-only fonts (Plus Jakarta Sans/Space Grotesk/Georgia), ZERO external @font-face or Google Fonts CDN.`;
}
