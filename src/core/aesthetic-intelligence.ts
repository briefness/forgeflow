/**
 * Node-side Aesthetic Intelligence & Live Reference Website Style DNA Extractor
 * (`src/core/aesthetic-intelligence.ts`).
 *
 * Re-exports the isomorphic taxonomy & 3-dial reasoning from `./aesthetic-taxonomy.js`
 * and adds SSRF-hardened Headless Chrome computed-style extraction for reference URLs.
 */
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  STYLE_FAMILIES,
  resolveDynamicAestheticBlueprint,
  type DesignDials,
  type WebsiteStyleFamily,
} from './aesthetic-taxonomy.js';
import {
  detectBrowserToolchain,
  launchIsolatedHeadlessChrome,
  MinimalCdpClient,
  waitForDebuggablePageTarget,
  withBrowserSlot,
} from './web-browser-verifier.js';

export { STYLE_FAMILIES, resolveDynamicAestheticBlueprint, type DesignDials, type WebsiteStyleFamily };

export interface ExtractedSectionBlueprint {
  heading: string;
  subtext: string;
  layoutHint:
    | 'hero-split'
    | 'hero-center'
    | 'data-table'
    | 'card-grid'
    | 'bento'
    | 'faq'
    | 'cta-banner'
    | 'section';
  itemCount: number;
  sampleLabels: string[];
}

export interface ExtractedUrlStyleDna {
  url: string;
  title?: string;
  polarity: 'dark' | 'light';
  backgroundColor: string;
  headerBackground?: string;
  surfaceColor: string;
  textColor: string;
  mutedTextColor?: string;
  accentColor: string;
  accentTextColor?: string;
  paletteSwatches?: string[];
  headingFont: string;
  bodyFont: string;
  h1FontSize?: string;
  borderRadius: string;
  ctaBorderRadius?: string;
  boxShadow: string;
  navItems?: string[];
  heroHeadline?: string;
  heroSubheadline?: string;
  heroCtas?: string[];
  heroLayout?: 'split-2col' | 'centered';
  sections?: ExtractedSectionBlueprint[];
  screenshotFile?: string | null;
}

function isBlockedPrivateHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (net.isIPv4(h)) {
    const p = h.split('.').map(Number);
    return (
      p[0] === 10 ||
      p[0] === 127 ||
      p[0] === 0 ||
      (p[0] === 169 && p[1] === 254) ||
      (p[0] === 172 && p[1]! >= 16 && p[1]! <= 31) ||
      (p[0] === 192 && p[1] === 168) ||
      (p[0] === 100 && p[1]! >= 64 && p[1]! <= 127)
    );
  }
  if (net.isIPv6(h)) {
    const clean = h.startsWith('::ffff:') ? h.slice(7) : h;
    if (net.isIPv4(clean)) return isBlockedPrivateHost(clean);
    return h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80');
  }
  return false;
}

export function findFirstPublicHttpsReferenceUrl(text: string): string | null {
  const matches = text.match(/https:\/\/[a-zA-Z0-9.-]+(?:\.[a-zA-Z]{2,})(?:\/[^\s"'<>)]*)?/g);
  if (!matches) return null;
  for (const raw of matches) {
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' && !isBlockedPrivateHost(u.hostname) && !/github\.com\/.*\.git$/i.test(u.href)) {
        return u.href;
      }
    } catch {
      // ignore invalid URL
    }
  }
  return null;
}

async function resolveAndVerifyPublicDns(hostname: string): Promise<boolean> {
  if (isBlockedPrivateHost(hostname)) return false;
  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records || records.length === 0) return false;
    return records.every((r) => !isBlockedPrivateHost(r.address));
  } catch {
    return false;
  }
}

/**
 * Formats an extracted live website blueprint into an authoritative design & layout contract
 * for S2 `creative-director` and S4 `fullstack-coder` so reference/replica requests faithfully
 * reproduce the target site's real palette, hero composition, section rhythm, and visual craft.
 */
export function formatReferenceReplicaPromptBlock(
  dna: ExtractedUrlStyleDna,
  isReplicaIntent = true
): string {
  const lines: string[] = [
    `[LIVE BENCHMARK WEBSITE VISUAL & STRUCTURAL BLUEPRINT — Extracted from ${dna.url}]`,
    isReplicaIntent
      ? 'REPLICA PRIORITY LAW: The user explicitly referenced this live benchmark website. You MUST faithfully mirror its real color polarity, primary brand accent, button geometry, hero layout split, and ordered section architecture (adapting copy/brand safely for local mock demo — NEVER ignore this blueprint or replace it with a generic template!).'
      : 'BENCHMARK INSPIRATION: Absorb this website’s concrete palette, surface polarity, typography, and section rhythm while tailoring content to the user’s product.',
    `- Title & Polarity: "${dna.title || dna.url}" | Polarity=${dna.polarity} | PageBg=${dna.backgroundColor} | HeaderBg=${dna.headerBackground || dna.backgroundColor} | CardSurface=${dna.surfaceColor}`,
    `- Brand Colors & Swatches: PrimaryAccent=${dna.accentColor} (onAccent=${dna.accentTextColor || 'auto'}) | Text=${dna.textColor} | Muted=${dna.mutedTextColor || 'muted'} | Swatches=[${(dna.paletteSwatches ?? []).slice(0, 6).join(', ')}]`,
    `- Typography & Geometry: HeadingFont=${dna.headingFont} (H1=${dna.h1FontSize || '48px'}) | BodyFont=${dna.bodyFont} | CardRadius=${dna.borderRadius} | CtaRadius=${dna.ctaBorderRadius || dna.borderRadius} | Shadow=${dna.boxShadow}`,
  ];
  if (dna.navItems && dna.navItems.length > 0) {
    lines.push(`- Top Navigation Bar Structure: [${dna.navItems.slice(0, 8).join(' | ')}]`);
  }
  if (dna.heroHeadline || dna.heroCtas?.length) {
    lines.push(
      `- Hero Section Composition (${dna.heroLayout || 'split-2col'}): Headline="${dna.heroHeadline || ''}" | Sub="${dna.heroSubheadline || ''}" | Primary CTAs=[${(dna.heroCtas ?? []).slice(0, 4).join(', ')}]`
    );
  }
  if (dna.sections && dna.sections.length > 0) {
    lines.push('- Ordered Page Section Architecture (mirror this exact rhythm & information density):');
    dna.sections.slice(0, 8).forEach((sec, idx) => {
      const sampleStr = sec.sampleLabels.length > 0 ? ` — elements: [${sec.sampleLabels.slice(0, 5).join(', ')}]` : '';
      lines.push(
        `  ${idx + 1}. [${sec.layoutHint}${sec.itemCount > 0 ? ` · ${sec.itemCount} items` : ''}] "${sec.heading}"${sec.subtext ? ` (${sec.subtext.slice(0, 72)})` : ''}${sampleStr}`
      );
    });
  }
  return lines.join('\n');
}

/**
 * `brandmd` / `awesome-design-md`-style Live Website Style & Structural Blueprint Extractor.
 * Performs DNS-level SSRF validation, visits the public HTTPS reference URL in an isolated
 * 1440x900 Headless Chrome session, extracts computed palette, typography, radii, navigation,
 * hero composition, and ordered section architecture, and optionally saves a desktop screenshot.
 * Respects anti-bot/CAPTCHA gates honestly (returns null without attempting any bypass).
 */
export async function extractLiveWebsiteStyleDna(
  rawUrl: string,
  options?: { saveScreenshotPath?: string }
): Promise<ExtractedUrlStyleDna | null> {
  if (process.env.FORGEFLOW_DISABLE_URL_STYLE_EXTRACT === 'true') return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || isBlockedPrivateHost(parsed.hostname)) return null;
  const dnsSafe = await resolveAndVerifyPublicDns(parsed.hostname);
  if (!dnsSafe) return null;

  const browser = detectBrowserToolchain(true);
  if (!browser.available || !browser.executablePath) return null;
  const exe = browser.executablePath;

  return withBrowserSlot(async () => {
    let chrome: { port: number; close: () => Promise<void> } | null = null;
    let cdp: MinimalCdpClient | null = null;
    try {
      chrome = await launchIsolatedHeadlessChrome(exe, { allowPublicNetwork: true });
      const wsUrl = await waitForDebuggablePageTarget(chrome.port, 8000);
      cdp = await MinimalCdpClient.connect(wsUrl);
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });

      const loadDone = new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 10_000);
        cdp!.on('Page.loadEventFired', () => {
          clearTimeout(t);
          resolve();
        });
      });
      await cdp.send('Page.navigate', { url: parsed.href }, 15_000);
      await loadDone;
      // Wait for SPA client hydration and hero fonts/assets
      await new Promise((r) => setTimeout(r, 2200));

      const extracted = await cdp.evaluate<(ExtractedUrlStyleDna & { antiBotChallenge?: boolean }) | null>(`(async () => {
        const b = document.body;
        if (!b || location.href.startsWith('chrome-error://')) return null;
        const title = (document.title || '').trim();
        const bodySample = (b.innerText || '').trim().slice(0, 600);
        if (
          /just a moment|attention required|verify you are human|checking your browser|access denied/i.test(title) ||
          (/verify you are human|enable javascript and cookies to continue/i.test(bodySample) && bodySample.length < 400)
        ) {
          return { antiBotChallenge: true };
        }

        // Scroll briefly to hydrate lazy-loaded sections, then return cleanly to top fold
        const docH = Math.max(document.documentElement.scrollHeight, b.scrollHeight || 0);
        for (const y of [Math.floor(docH * 0.35), Math.floor(docH * 0.7), 0]) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 120));
        }

        function parseRgba(str) {
          const m = String(str || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
          if (!m) return null;
          return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
        }
        function toHex(rgba) {
          if (!rgba) return '';
          return '#' + [rgba[0], rgba[1], rgba[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
        }
        function saturation(rgba) {
          if (!rgba) return 0;
          const mx = Math.max(rgba[0], rgba[1], rgba[2]);
          const mn = Math.min(rgba[0], rgba[1], rgba[2]);
          return mx === 0 ? 0 : (mx - mn) / mx;
        }
        function isVis(el) {
          if (!el || el.hidden) return false;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.05) return false;
          const r = el.getBoundingClientRect();
          return r.width > 4 && r.height > 4;
        }

        const bs = getComputedStyle(b);
        const hsHtml = getComputedStyle(document.documentElement);
        const bodyBgRgba = parseRgba(bs.backgroundColor);
        const htmlBgRgba = parseRgba(hsHtml.backgroundColor);
        const effectiveBg = (bodyBgRgba && bodyBgRgba[3] > 0.2 ? bodyBgRgba : htmlBgRgba) || [11, 14, 19, 1];
        const lum = (effectiveBg[0] * 299 + effectiveBg[1] * 587 + effectiveBg[2] * 114) / 1000;
        const polarity = lum < 125 ? 'dark' : 'light';

        const headerEl = Array.from(
          document.querySelectorAll('header, nav, [role="banner"], [class*="header"], [class*="navbar"], [class*="topbar"]')
        ).find((el) => {
          if (!isVis(el)) return false;
          const r = el.getBoundingClientRect();
          return r.top <= 40 && r.width >= window.innerWidth * 0.5 && r.height >= 36 && r.height <= 140;
        });
        const headerBgRgba = headerEl ? parseRgba(getComputedStyle(headerEl).backgroundColor) : null;
        function cleanText(el) {
          return String((el && (el.innerText || el.textContent)) || '').replace(/\\s+/g, ' ').trim();
        }

        // Collect primary vibrant CTA accent colors & top swatches
        const colorFreq = new Map();
        let accentColor = '';
        let accentTextColor = '';
        let ctaBorderRadius = '';
        const ctaEls = Array.from(document.querySelectorAll('button, a[class*="btn"], a[class*="cta"], a[class*="primary"], a[class*="register"], a[class*="trade"]'))
          .filter(isVis)
          .slice(0, 60);
        for (const el of ctaEls) {
          const st = getComputedStyle(el);
          const bg = parseRgba(st.backgroundColor);
          if (bg && bg[3] >= 0.6) {
            const hex = toHex(bg);
            colorFreq.set(hex, (colorFreq.get(hex) || 0) + (saturation(bg) > 0.35 ? 3 : 1));
            if (!accentColor && saturation(bg) >= 0.35) {
              accentColor = hex;
              const fg = parseRgba(st.color);
              if (fg) accentTextColor = toHex(fg);
              if (st.borderRadius && st.borderRadius !== '0px') ctaBorderRadius = st.borderRadius;
            }
          }
        }
        if (!accentColor && ctaEls[0]) {
          const st = getComputedStyle(ctaEls[0]);
          accentColor = toHex(parseRgba(st.backgroundColor)) || toHex(parseRgba(st.color)) || (polarity === 'dark' ? '#00f0ff' : '#0f172a');
          ctaBorderRadius = st.borderRadius || '10px';
        }
        const paletteSwatches = [...colorFreq.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([hex]) => hex);

        // Find primary card surface & muted text
        const cardEl = Array.from(document.querySelectorAll('article, [class*="card"], [class*="panel"], section > div > div'))
          .find((el) => {
            if (!isVis(el)) return false;
            const r = el.getBoundingClientRect();
            if (r.width < 180 || r.height < 100 || r.width > window.innerWidth * 0.85) return false;
            const bg = parseRgba(getComputedStyle(el).backgroundColor);
            return Boolean(bg && bg[3] >= 0.15 && toHex(bg) !== toHex(effectiveBg));
          });
        const cardStyle = cardEl ? getComputedStyle(cardEl) : bs;

        const h1 = Array.from(document.querySelectorAll('h1')).find(isVis) || Array.from(document.querySelectorAll('h2')).find(isVis);
        const h1Style = h1 ? getComputedStyle(h1) : bs;
        const mutedEl = Array.from(document.querySelectorAll('p, span')).find((el) => {
          if (!isVis(el) || (el.textContent || '').trim().length < 18) return false;
          const c = toHex(parseRgba(getComputedStyle(el).color));
          return Boolean(c && c !== toHex(parseRgba(h1Style.color)));
        });

        // Navigation items (works for both semantic <header>/<nav> and SPA div-based navbars)
        const navRoot = headerEl || b;
        const navItems = [...new Set(
          Array.from(navRoot.querySelectorAll('a, button, [role="menuitem"], li, [class*="nav"] span, [class*="menu"] span'))
            .filter((el) => {
              if (!isVis(el)) return false;
              const r = el.getBoundingClientRect();
              if (r.top < 0 || r.top > 110 || r.height > 72) return false;
              // Prefer leaf controls/labels over wrapper containers that concatenate 5 links
              return el.children.length <= 2;
            })
            .map((el) => cleanText(el))
            .filter((t) => t.length >= 2 && t.length <= 22 && !/^\\d+$/.test(t))
        )].slice(0, 10);

        // Hero analysis
        const h1Rect = h1 ? h1.getBoundingClientRect() : null;
        const heroLayout = h1Rect && h1Rect.left < window.innerWidth * 0.25 && h1Rect.width < window.innerWidth * 0.62
          ? 'split-2col'
          : 'centered';
        const heroScope = h1?.closest('section, header, main > div') || (h1?.parentElement?.parentElement) || b;
        const h1Text = cleanText(h1);
        const heroSub = Array.from(heroScope.querySelectorAll('p, h2, [class*="sub"], [class*="desc"]'))
          .filter(isVis)
          .map((el) => cleanText(el))
          .find((t) => t.length >= 12 && t.length <= 180 && t !== h1Text) || '';
        const heroCtas = [...new Set(
          Array.from(heroScope.querySelectorAll('button, a'))
            .filter((el) => {
              if (!isVis(el)) return false;
              const r = el.getBoundingClientRect();
              return r.top >= 80 && r.top < 860 && r.height >= 32;
            })
            .map((el) => cleanText(el))
            .filter((t) => t.length >= 2 && t.length <= 28)
        )].slice(0, 5);

        // Ordered page sections blueprint (universal heading-anchored + SPA visual-heading discovery)
        const semanticHeadings = Array.from(document.querySelectorAll('h1, h2, h3'))
          .filter((el) => {
            if (!isVis(el)) return false;
            const fs = parseFloat(getComputedStyle(el).fontSize || '0');
            if (el.tagName === 'H3' && fs < 22) return false;
            const txt = cleanText(el);
            return txt.length >= 3 && txt.length <= 80;
          });
        const visualHeadings = semanticHeadings.length >= 4
          ? []
          : Array.from(document.querySelectorAll('h1, h2, h3, [class*="title"], [class*="heading"], section p, main p, div'))
              .filter((el) => {
                if (!isVis(el) || el.children.length > 2) return false;
                const st = getComputedStyle(el);
                const fs = parseFloat(st.fontSize || '0');
                const fw = parseInt(st.fontWeight || '400', 10) || 400;
                if (fs < 26 || fw < 500) return false;
                const r = el.getBoundingClientRect();
                if (r.top < 110 || r.height > 180) return false;
                const txt = cleanText(el);
                return txt.length >= 4 && txt.length <= 72;
              })
              .slice(0, 20);
        const headingAnchors = [...new Set([...semanticHeadings, ...visualHeadings])]
          .sort((a, c) => a.getBoundingClientRect().top - c.getBoundingClientRect().top);

        const sections = [];
        const seenHeadings = new Set();
        for (const headingEl of headingAnchors) {
          if (sections.length >= 8) break;
          const heading = cleanText(headingEl).slice(0, 64);
          if (!heading || seenHeadings.has(heading)) continue;
          seenHeadings.add(heading);

          // Walk up 1..5 ancestors to find the enclosing page band container
          let sec = headingEl.parentElement || b;
          let cur = headingEl.parentElement;
          for (let depth = 0; depth < 5 && cur && cur !== b; depth += 1) {
            const cr = cur.getBoundingClientRect();
            if (cr.width >= window.innerWidth * 0.55 && cr.height >= 120 && cr.height <= 2400) {
              sec = cur;
              if (cur.tagName === 'SECTION' || /section|module|floor|block|container/i.test(String(cur.className || ''))) {
                break;
              }
            }
            cur = cur.parentElement;
          }

          const subtext = Array.from(sec.querySelectorAll('p, [class*="desc"], [class*="sub"]'))
            .filter(isVis)
            .map((p) => cleanText(p))
            .find((t) => t.length >= 10 && t.length <= 140 && t !== heading) || '';
          const hasTable = Boolean(sec.querySelector('table'));
          const cardCount = sec.querySelectorAll('article, [class*="card"], [class*="item"], li').length;
          const faqCount = sec.querySelectorAll('[aria-expanded], details, [class*="faq"]').length;
          const layoutHint = sections.length === 0
            ? (heroLayout === 'split-2col' ? 'hero-split' : 'hero-center')
            : hasTable
              ? 'data-table'
              : faqCount >= 2
                ? 'faq'
                : cardCount >= 5
                  ? 'bento'
                  : cardCount >= 2
                    ? 'card-grid'
                    : sec.getBoundingClientRect().height < 420
                      ? 'cta-banner'
                      : 'section';
          const sampleLabels = [...new Set(
            Array.from(sec.querySelectorAll('h3, h4, th, button, [role="tab"], a'))
              .filter((el) => isVis(el) && el.children.length <= 2)
              .map((el) => cleanText(el))
              .filter((t) => t.length >= 2 && t.length <= 26 && t !== heading)
          )].slice(0, 6);
          sections.push({
            heading,
            subtext,
            layoutHint,
            itemCount: hasTable ? sec.querySelectorAll('tbody tr').length : Math.min(cardCount, 24),
            sampleLabels,
          });
        }

        return {
          url: location.href,
          title: title.slice(0, 80),
          polarity,
          backgroundColor: toHex(effectiveBg) || bs.backgroundColor || '#0b0e13',
          headerBackground: toHex(headerBgRgba) || toHex(effectiveBg),
          surfaceColor: toHex(parseRgba(cardStyle.backgroundColor)) || toHex(effectiveBg),
          textColor: toHex(parseRgba(h1Style.color)) || toHex(parseRgba(bs.color)) || '#f8fafc',
          mutedTextColor: mutedEl ? toHex(parseRgba(getComputedStyle(mutedEl).color)) : '',
          accentColor,
          accentTextColor,
          paletteSwatches,
          headingFont: (h1Style.fontFamily || '').slice(0, 120),
          bodyFont: (bs.fontFamily || '').slice(0, 120),
          h1FontSize: h1Style.fontSize || '48px',
          borderRadius: cardStyle.borderRadius && cardStyle.borderRadius !== '0px' ? cardStyle.borderRadius : (ctaBorderRadius || '12px'),
          ctaBorderRadius: ctaBorderRadius || '10px',
          boxShadow: cardStyle.boxShadow && cardStyle.boxShadow !== 'none' ? cardStyle.boxShadow.slice(0, 140) : 'none',
          navItems,
          heroHeadline: h1Text.slice(0, 120),
          heroSubheadline: heroSub.slice(0, 180),
          heroCtas,
          heroLayout,
          sections,
        };
      })()`);

      if (!extracted || extracted.antiBotChallenge) {
        return null;
      }

      if (options?.saveScreenshotPath) {
        try {
          const shot = (await cdp.send(
            'Page.captureScreenshot',
            { format: 'png', captureBeyondViewport: false },
            15_000
          )) as { data?: string };
          if (shot.data) {
            fs.mkdirSync(path.dirname(options.saveScreenshotPath), { recursive: true });
            fs.writeFileSync(options.saveScreenshotPath, Buffer.from(shot.data, 'base64'));
            extracted.screenshotFile = path.basename(options.saveScreenshotPath);
          }
        } catch {
          // Non-fatal screenshot error
        }
      }

      return extracted;
    } catch {
      return null;
    } finally {
      if (cdp) {
        await cdp.send('Browser.close', {}, 1500).catch(() => {});
        cdp.close();
      }
      if (chrome) await chrome.close();
    }
  });
}
