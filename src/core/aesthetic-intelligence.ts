/**
 * Node-side Aesthetic Intelligence & Live Reference Website Style DNA Extractor
 * (`src/core/aesthetic-intelligence.ts`).
 *
 * Re-exports the isomorphic taxonomy & 3-dial reasoning from `./aesthetic-taxonomy.js`
 * and adds SSRF-hardened Headless Chrome computed-style extraction for reference URLs.
 */
import net from 'node:net';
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

export interface ExtractedUrlStyleDna {
  url: string;
  polarity: 'dark' | 'light';
  backgroundColor: string;
  surfaceColor: string;
  textColor: string;
  accentColor: string;
  headingFont: string;
  bodyFont: string;
  borderRadius: string;
  boxShadow: string;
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
      (p[0] === 192 && p[1] === 168)
    );
  }
  if (net.isIPv6(h)) {
    return h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80');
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

/**
 * `brandmd` / `awesome-design-md`-style Live Website Style DNA Extractor.
 * Visits a public HTTPS reference URL in isolated Headless Chrome (SSRF-guarded)
 * and extracts real computed surface/accent palette, font families, border radius, and shadow tokens.
 */
export async function extractLiveWebsiteStyleDna(rawUrl: string): Promise<ExtractedUrlStyleDna | null> {
  if (process.env.FORGEFLOW_DISABLE_URL_STYLE_EXTRACT === 'true') return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || isBlockedPrivateHost(parsed.hostname)) return null;
  const browser = detectBrowserToolchain(true);
  if (!browser.available || !browser.executablePath) return null;
  const exe = browser.executablePath;

  return withBrowserSlot(async () => {
    let chrome: { port: number; close: () => Promise<void> } | null = null;
    let cdp: MinimalCdpClient | null = null;
    try {
      chrome = await launchIsolatedHeadlessChrome(exe);
      const wsUrl = await waitForDebuggablePageTarget(chrome.port, 5000);
      cdp = await MinimalCdpClient.connect(wsUrl);
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Page.navigate', { url: parsed.href });
      await new Promise((r) => setTimeout(r, 1800));

      return await cdp.evaluate<ExtractedUrlStyleDna | null>(`(() => {
        const b = document.body;
        if (!b) return null;
        const bs = getComputedStyle(b);
        const h1 = document.querySelector('h1, h2');
        const hs = h1 ? getComputedStyle(h1) : bs;
        const btn = document.querySelector('a[class*="btn"], button, a[href]');
        const bts = btn ? getComputedStyle(btn) : bs;
        const card = document.querySelector('article, section div[class*="card"], main > section > div');
        const cs = card ? getComputedStyle(card) : bs;
        const m = (bs.backgroundColor || '').match(/\\d+/g);
        const lum = m ? (Number(m[0]) * 299 + Number(m[1]) * 587 + Number(m[2]) * 114) / 1000 : 255;
        return {
          url: location.href,
          polarity: lum < 110 ? 'dark' : 'light',
          backgroundColor: bs.backgroundColor || '#0b0e13',
          surfaceColor: cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? cs.backgroundColor : bs.backgroundColor,
          textColor: hs.color || bs.color || '#f8fafc',
          accentColor: bts.backgroundColor && bts.backgroundColor !== 'rgba(0, 0, 0, 0)' ? bts.backgroundColor : bts.color,
          headingFont: (hs.fontFamily || '').slice(0, 120),
          bodyFont: (bs.fontFamily || '').slice(0, 120),
          borderRadius: cs.borderRadius && cs.borderRadius !== '0px' ? cs.borderRadius : (bts.borderRadius || '12px'),
          boxShadow: cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow.slice(0, 140) : 'none',
        };
      })()`);
    } catch {
      return null;
    } finally {
      cdp?.close();
      if (chrome) await chrome.close();
    }
  });
}
