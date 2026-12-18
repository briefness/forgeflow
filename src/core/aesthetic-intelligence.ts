import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { STYLE_FAMILIES, resolveDynamicAestheticBlueprint, type DesignDials, type WebsiteStyleFamily } from './aesthetic-taxonomy.js';
import { detectBrowserToolchain, withPlaywrightPage } from './web-browser-verifier.js';

export { STYLE_FAMILIES, resolveDynamicAestheticBlueprint, type DesignDials, type WebsiteStyleFamily };

export interface ExtractedSectionBlueprint {
  heading: string;
  subtext: string;
  layoutHint: 'hero-split' | 'hero-center' | 'data-table' | 'card-grid' | 'bento' | 'faq' | 'cta-banner' | 'section';
  itemCount: number;
  sampleLabels: string[];
}

export interface ExtractedUrlStyleDna {
  url: string; title?: string; polarity: 'dark' | 'light'; backgroundColor: string; headerBackground?: string;
  surfaceColor: string; textColor: string; mutedTextColor?: string; accentColor: string; accentTextColor?: string;
  paletteSwatches?: string[]; headingFont: string; bodyFont: string; h1FontSize?: string; borderRadius: string;
  ctaBorderRadius?: string; boxShadow: string; navItems?: string[]; heroHeadline?: string; heroSubheadline?: string;
  heroCtas?: string[]; heroLayout?: 'split-2col' | 'centered'; sections?: ExtractedSectionBlueprint[]; screenshotFile?: string | null;
}

function isBlockedPrivateHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || /\.(local|internal)$/.test(h)) return true;
  if (net.isIPv4(h)) {
    const [a = 0, b = 0] = h.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (net.isIPv6(h)) {
    const clean = h.startsWith('::ffff:') ? h.slice(7) : h;
    return net.isIPv4(clean) ? isBlockedPrivateHost(clean) : h === '::1' || h === '::' || /^(?:fc|fd|fe80)/.test(h);
  }
  return false;
}

export function findFirstPublicHttpsReferenceUrl(text: string): string | null {
  for (const raw of text.match(/https:\/\/[a-zA-Z0-9.-]+(?:\.[a-zA-Z]{2,})(?:\/[^\s"'<>)]*)?/g) ?? []) {
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' && !isBlockedPrivateHost(u.hostname) && !/github\.com\/.*\.git$/i.test(u.href)) return u.href;
    } catch { /* ignore */ }
  }
  return null;
}

async function resolvePublicDns(hostname: string): Promise<boolean> {
  if (isBlockedPrivateHost(hostname)) return false;
  try {
    const recs = await dns.lookup(hostname, { all: true });
    return recs.length > 0 && recs.every((r) => !isBlockedPrivateHost(r.address));
  } catch { return false; }
}

export function formatReferenceReplicaPromptBlock(dna: ExtractedUrlStyleDna, isReplicaIntent = true): string {
  const lines = [
    `[LIVE BENCHMARK WEBSITE VISUAL & STRUCTURAL BLUEPRINT — Extracted from ${dna.url}]`,
    isReplicaIntent
      ? 'REPLICA PRIORITY LAW: Faithfully mirror its real color polarity, primary brand accent, button geometry, hero layout split, and ordered section architecture.'
      : 'BENCHMARK INSPIRATION: Absorb this website’s palette, polarity, typography, and section rhythm while tailoring content to the user’s product.',
    `- Title & Polarity: "${dna.title || dna.url}" | Polarity=${dna.polarity} | PageBg=${dna.backgroundColor} | HeaderBg=${dna.headerBackground || dna.backgroundColor} | CardSurface=${dna.surfaceColor}`,
    `- Brand Colors & Swatches: PrimaryAccent=${dna.accentColor} (onAccent=${dna.accentTextColor || 'auto'}) | Text=${dna.textColor} | Muted=${dna.mutedTextColor || 'muted'} | Swatches=[${(dna.paletteSwatches ?? []).slice(0, 6).join(', ')}]`,
    `- Typography & Geometry: HeadingFont=${dna.headingFont} (H1=${dna.h1FontSize || '48px'}) | BodyFont=${dna.bodyFont} | CardRadius=${dna.borderRadius} | CtaRadius=${dna.ctaBorderRadius || dna.borderRadius} | Shadow=${dna.boxShadow}`,
  ];
  if (dna.navItems?.length) lines.push(`- Top Navigation Bar Structure: [${dna.navItems.slice(0, 8).join(' | ')}]`);
  if (dna.heroHeadline || dna.heroCtas?.length) {
    lines.push(`- Hero Section Composition (${dna.heroLayout || 'split-2col'}): Headline="${dna.heroHeadline || ''}" | Sub="${dna.heroSubheadline || ''}" | Primary CTAs=[${(dna.heroCtas ?? []).slice(0, 4).join(', ')}]`);
  }
  if (dna.sections?.length) {
    lines.push('- Ordered Page Section Architecture:');
    dna.sections.slice(0, 8).forEach((s, i) => {
      lines.push(`  ${i + 1}. [${s.layoutHint}${s.itemCount > 0 ? ` · ${s.itemCount} items` : ''}] "${s.heading}"${s.subtext ? ` (${s.subtext.slice(0, 72)})` : ''}${s.sampleLabels.length ? ` — elements: [${s.sampleLabels.slice(0, 5).join(', ')}]` : ''}`);
    });
  }
  return lines.join('\n');
}

const EXTRACT_STYLE_DNA_SCRIPT = `(async () => {
  const b = document.body; if (!b || location.href.startsWith('chrome-error://')) return null;
  const title = (document.title || '').trim(), sample = (b.innerText || '').trim().slice(0, 600);
  if (/just a moment|attention required|verify you are human|checking your browser|access denied/i.test(title) || (/verify you are human|enable javascript and cookies to continue/i.test(sample) && sample.length < 400)) return { antiBotChallenge: true };
  const docH = Math.max(document.documentElement.scrollHeight, b.scrollHeight || 0);
  for (const y of [Math.floor(docH*0.35), Math.floor(docH*0.7), 0]) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); }
  const rgba = (s) => { const m = String(s||'').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/); return m ? [Number(m[1]),Number(m[2]),Number(m[3]),m[4]===undefined?1:Number(m[4])] : null; };
  const hex = (c) => c ? '#' + c.slice(0,3).map((v) => v.toString(16).padStart(2,'0')).join('') : '';
  const sat = (c) => { if (!c) return 0; const mx = Math.max(c[0],c[1],c[2]), mn = Math.min(c[0],c[1],c[2]); return mx ? (mx-mn)/mx : 0; };
  const vis = (el) => { if (!el || el.hidden) return false; const st = getComputedStyle(el); if (st.display==='none'||st.visibility==='hidden'||parseFloat(st.opacity||'1')<0.05) return false; const r = el.getBoundingClientRect(); return r.width>4 && r.height>4; };
  const txt = (el) => String(el?.innerText || el?.textContent || '').replace(/\\s+/g, ' ').trim();
  const bs = getComputedStyle(b), bBg = rgba(bs.backgroundColor), hBg = rgba(getComputedStyle(document.documentElement).backgroundColor);
  const bg = (bBg && bBg[3]>0.2 ? bBg : hBg) || [11,14,19,1];
  const polarity = (bg[0]*299+bg[1]*587+bg[2]*114)/1000 < 125 ? 'dark' : 'light';
  const hdr = Array.from(document.querySelectorAll('header,nav,[role="banner"],[class*="header"],[class*="navbar"]')).find((el) => { if (!vis(el)) return false; const r = el.getBoundingClientRect(); return r.top<=40 && r.width>=window.innerWidth*0.5 && r.height>=36 && r.height<=140; });
  const freq = new Map(); let accent = '', accentTxt = '', ctaRad = '';
  const ctas = Array.from(document.querySelectorAll('button,a[class*="btn"],a[class*="cta"],a[class*="primary"]')).filter(vis).slice(0, 60);
  for (const el of ctas) {
    const st = getComputedStyle(el), c = rgba(st.backgroundColor);
    if (c && c[3] >= 0.6) {
      const h = hex(c); freq.set(h, (freq.get(h)||0) + (sat(c)>0.35 ? 3 : 1));
      if (!accent && sat(c)>=0.35) { accent = h; accentTxt = hex(rgba(st.color)); if (st.borderRadius!=='0px') ctaRad = st.borderRadius; }
    }
  }
  if (!accent && ctas[0]) { const st = getComputedStyle(ctas[0]); accent = hex(rgba(st.backgroundColor)) || hex(rgba(st.color)) || (polarity==='dark'?'#00f0ff':'#0f172a'); ctaRad = st.borderRadius || '10px'; }
  const cardEl = Array.from(document.querySelectorAll('article,[class*="card"],[class*="panel"]')).find((el) => { if (!vis(el)) return false; const r = el.getBoundingClientRect(); if (r.width<180||r.height<100||r.width>window.innerWidth*0.85) return false; const c = rgba(getComputedStyle(el).backgroundColor); return Boolean(c && c[3]>=0.15 && hex(c)!==hex(bg)); });
  const cs = cardEl ? getComputedStyle(cardEl) : bs;
  const h1 = Array.from(document.querySelectorAll('h1')).find(vis) || Array.from(document.querySelectorAll('h2')).find(vis);
  const h1s = h1 ? getComputedStyle(h1) : bs;
  const navItems = [...new Set(Array.from((hdr||b).querySelectorAll('a,button,[role="menuitem"],li')).filter((el) => vis(el) && el.children.length<=2 && el.getBoundingClientRect().top>=0 && el.getBoundingClientRect().top<=110).map(txt).filter((t) => t.length>=2 && t.length<=22 && !/^\\d+$/.test(t)))].slice(0, 10);
  const h1r = h1?.getBoundingClientRect();
  const heroLayout = h1r && h1r.left < window.innerWidth*0.25 && h1r.width < window.innerWidth*0.62 ? 'split-2col' : 'centered';
  const heroScope = h1?.closest('section,header,main > div') || b, h1Txt = txt(h1);
  const heroSub = Array.from(heroScope.querySelectorAll('p,h2,[class*="sub"],[class*="desc"]')).filter(vis).map(txt).find((t) => t.length>=12 && t.length<=180 && t!==h1Txt) || '';
  const heroCtas = [...new Set(Array.from(heroScope.querySelectorAll('button,a')).filter((el) => vis(el) && el.getBoundingClientRect().top>=80 && el.getBoundingClientRect().top<860 && el.getBoundingClientRect().height>=32).map(txt).filter((t) => t.length>=2 && t.length<=28))].slice(0, 5);
  const headings = Array.from(document.querySelectorAll('h1,h2,h3')).filter((el) => vis(el) && (el.tagName!=='H3' || parseFloat(getComputedStyle(el).fontSize||'0')>=22) && txt(el).length>=3 && txt(el).length<=80).sort((a,c) => a.getBoundingClientRect().top - c.getBoundingClientRect().top);
  const sections = [], seen = new Set();
  for (const hEl of headings) {
    if (sections.length >= 8) break;
    const heading = txt(hEl).slice(0, 64); if (!heading || seen.has(heading)) continue; seen.add(heading);
    let sec = hEl.parentElement || b, cur = hEl.parentElement;
    for (let d = 0; d < 5 && cur && cur !== b; d++) { const cr = cur.getBoundingClientRect(); if (cr.width>=window.innerWidth*0.55 && cr.height>=120 && cr.height<=2400) { sec = cur; if (cur.tagName==='SECTION') break; } cur = cur.parentElement; }
    const hasTbl = Boolean(sec.querySelector('table')), cards = sec.querySelectorAll('article,[class*="card"],li').length, faqs = sec.querySelectorAll('[aria-expanded],details,[class*="faq"]').length;
    sections.push({
      heading, subtext: Array.from(sec.querySelectorAll('p,[class*="desc"]')).filter(vis).map(txt).find((t) => t.length>=10 && t.length<=140 && t!==heading) || '',
      layoutHint: sections.length===0 ? (heroLayout==='split-2col'?'hero-split':'hero-center') : hasTbl ? 'data-table' : faqs>=2 ? 'faq' : cards>=5 ? 'bento' : cards>=2 ? 'card-grid' : sec.getBoundingClientRect().height<420 ? 'cta-banner' : 'section',
      itemCount: hasTbl ? sec.querySelectorAll('tbody tr').length : Math.min(cards, 24),
      sampleLabels: [...new Set(Array.from(sec.querySelectorAll('h3,h4,th,button,[role="tab"],a')).filter((e) => vis(e)&&e.children.length<=2).map(txt).filter((t) => t.length>=2&&t.length<=26&&t!==heading))].slice(0, 6),
    });
  }
  return {
    url: location.href, title: title.slice(0,80), polarity, backgroundColor: hex(bg) || '#0b0e13',
    headerBackground: hex(hdr ? rgba(getComputedStyle(hdr).backgroundColor) : null) || hex(bg),
    surfaceColor: hex(rgba(cs.backgroundColor)) || hex(bg), textColor: hex(rgba(h1s.color)) || hex(rgba(bs.color)) || '#f8fafc',
    accentColor: accent, accentTextColor: accentTxt, paletteSwatches: [...freq.entries()].sort((a,b)=>b[1]-a[1]).slice(0,6).map(([k])=>k),
    headingFont: (h1s.fontFamily||'').slice(0,120), bodyFont: (bs.fontFamily||'').slice(0,120), h1FontSize: h1s.fontSize || '48px',
    borderRadius: cs.borderRadius && cs.borderRadius!=='0px' ? cs.borderRadius : (ctaRad || '12px'), ctaBorderRadius: ctaRad || '10px',
    boxShadow: cs.boxShadow && cs.boxShadow!=='none' ? cs.boxShadow.slice(0,140) : 'none',
    navItems, heroHeadline: h1Txt.slice(0,120), heroSubheadline: heroSub.slice(0,180), heroCtas, heroLayout, sections,
  };
})()`;

export async function extractLiveWebsiteStyleDna(rawUrl: string, options?: { saveScreenshotPath?: string }): Promise<ExtractedUrlStyleDna | null> {
  if (process.env.FORGEFLOW_DISABLE_URL_STYLE_EXTRACT === 'true') return null;
  let parsed: URL;
  try { parsed = new URL(rawUrl); } catch { return null; }
  if (parsed.protocol !== 'https:' || isBlockedPrivateHost(parsed.hostname) || !(await resolvePublicDns(parsed.hostname))) return null;
  const browser = detectBrowserToolchain(true);
  if (!browser.available || !browser.executablePath) return null;

  try {
    return await withPlaywrightPage({ executablePath: browser.executablePath, allowPublicNetwork: true, viewport: { width: 1440, height: 900 } }, async (page) => {
      await page.goto(parsed.href, { waitUntil: 'load', timeout: 15_000 });
      await page.waitForTimeout(1800);
      const extracted = await page.evaluate(EXTRACT_STYLE_DNA_SCRIPT) as (ExtractedUrlStyleDna & { antiBotChallenge?: boolean }) | null;
      if (!extracted || extracted.antiBotChallenge) return null;
      if (options?.saveScreenshotPath) {
        try {
          fs.mkdirSync(path.dirname(options.saveScreenshotPath), { recursive: true });
          await page.screenshot({ path: options.saveScreenshotPath });
          extracted.screenshotFile = path.basename(options.saveScreenshotPath);
        } catch { /* non-fatal */ }
      }
      return extracted;
    });
  } catch {
    return null;
  }
}
