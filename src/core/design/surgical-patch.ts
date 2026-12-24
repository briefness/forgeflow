/**
 * S2 Regional Surgical Patch Engine.
 * Supports picking any semantic region in the S2 prototype iframe and emitting a tightly scoped
 * SEARCH/REPLACE directive so already-approved sections stay byte-identical.
 */

export interface SurgicalPatchDirective {
  selector: string;
  instruction: string;
}

export interface RegionPatchContext {
  matched: boolean;
  selector: string;
  snippet: string;
  promptDirective: string;
}

const SAFE_SELECTOR_RE = /^[a-zA-Z0-9#._\-[\]="'\s:]+$/;

export function parseSurgicalPatchDirective(humanFeedback?: string | null): SurgicalPatchDirective | null {
  if (!humanFeedback) return null;
  const m = humanFeedback.match(/\[SURGICAL_PATCH:([^\]\r\n]{1,80})\]\s*([\s\S]*)/i);
  if (!m?.[1]) return null;
  const selector = m[1].trim();
  if (!selector || !SAFE_SELECTOR_RE.test(selector)) return null;
  const instruction = (m[2] ?? '').replace(/\[AESTHETIC_CREATIVITY:\d{1,3}\]/gi, '').trim() || 'Refine visual spacing, hierarchy, and polish for this selected region only.';
  return { selector, instruction };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findMatchingTagSnippet(html: string, selector: string): string | null {
  const clean = selector.trim();
  let startIdx = -1;
  if (clean.startsWith('#')) {
    const id = escapeRegExp(clean.slice(1));
    const m = new RegExp(`<([a-z][a-z0-9-]*)\\b[^>]*\\bid=["']${id}["'][^>]*>`, 'i').exec(html);
    if (m?.index !== undefined) startIdx = m.index;
  } else if (clean.startsWith('.')) {
    const cls = escapeRegExp(clean.slice(1));
    const m = new RegExp(`<([a-z][a-z0-9-]*)\\b[^>]*\\bclass=["'][^"']*\\b${cls}\\b[^"']*["'][^>]*>`, 'i').exec(html);
    if (m?.index !== undefined) startIdx = m.index;
  } else if (/^\[data-testid=["']?([a-zA-Z0-9_-]+)["']?\]$/i.test(clean)) {
    const tid = escapeRegExp(clean.match(/data-testid=["']?([a-zA-Z0-9_-]+)/i)![1]!);
    const m = new RegExp(`<([a-z][a-z0-9-]*)\\b[^>]*\\bdata-testid=["']${tid}["'][^>]*>`, 'i').exec(html);
    if (m?.index !== undefined) startIdx = m.index;
  } else if (/^[a-z][a-z0-9-]*$/i.test(clean)) {
    const tag = escapeRegExp(clean);
    const m = new RegExp(`<${tag}\\b[^>]*>`, 'i').exec(html);
    if (m?.index !== undefined) startIdx = m.index;
  }
  if (startIdx < 0) return null;
  return html.slice(startIdx, startIdx + 2400);
}

export function extractRegionPatchContext(html: string, selector: string, instruction = ''): RegionPatchContext {
  const snippet = findMatchingTagSnippet(html, selector);
  const matched = Boolean(snippet);
  const promptDirective = [
    `SURGICAL REGION PATCH MODE — TARGET SELECTOR: \`${selector}\``,
    instruction ? `REQUESTED CHANGE: ${instruction}` : '',
    'STRICT LOCK RULE: Modify ONLY the targeted region (`' + selector + '`) and its directly scoped CSS rules. Keep EVERY other section, palette polarity, display font, navigation, and centerpiece artifact BYTE-IDENTICAL.',
    'OUTPUT FORMAT: Emit ONLY minimal standalone Aider SEARCH/REPLACE patch blocks on `.pipeline/design-prototype.html` (do NOT re-emit the entire HTML document).',
    matched && snippet ? `\nTARGET REGION EXCERPT:\n\`\`\`html\n${snippet.slice(0, 1400)}\n\`\`\`` : '',
  ].filter(Boolean).join('\n');
  return { matched, selector, snippet: snippet ?? '', promptDirective };
}

export const REGION_INSPECTOR_SCRIPT = `<script id="ff-region-inspector">(function(){
var box=document.createElement('div');
box.setAttribute('aria-hidden','true');
box.style.cssText='position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #f59e0b;background:rgba(245,158,11,0.12);border-radius:6px;display:none;';
var badge=document.createElement('div');
badge.style.cssText='position:fixed;z-index:2147483647;pointer-events:none;background:#111318;color:#fbbf24;font:600 11px/1 ui-monospace,monospace;padding:4px 7px;border-radius:4px;display:none;white-space:nowrap;';
document.body.appendChild(box);document.body.appendChild(badge);
function pick(t){
  var el=t&&t.nodeType===1?t:null;
  if(!el||el===box||el===badge||el===document.body||el===document.documentElement)return null;
  return el.closest('[data-testid],[id],section,header,footer,article,nav,main')||el;
}
function selOf(el){
  if(el.id&&/^[a-zA-Z0-9_-]+$/.test(el.id))return '#'+el.id;
  var tid=el.getAttribute('data-testid');if(tid&&/^[a-zA-Z0-9_-]+$/.test(tid))return '[data-testid="'+tid+'"]';
  var cls=Array.from(el.classList||[]).find(function(c){return /^[a-zA-Z][a-zA-Z0-9_-]{1,30}$/.test(c)&&c.indexOf('ff-p-')!==0;});
  if(cls)return '.'+cls;
  return el.tagName.toLowerCase();
}
document.addEventListener('pointermove',function(e){
  var el=pick(e.target);if(!el){box.style.display='none';badge.style.display='none';return;}
  var r=el.getBoundingClientRect();
  box.style.cssText='position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #f59e0b;background:rgba(245,158,11,0.12);border-radius:6px;display:block;left:'+r.left+'px;top:'+r.top+'px;width:'+r.width+'px;height:'+r.height+'px;';
  badge.textContent=selOf(el);
  badge.style.display='block';
  badge.style.left=Math.max(4,r.left)+'px';
  badge.style.top=Math.max(4,r.top>24?r.top-22:r.top+4)+'px';
},{passive:true,capture:true});
document.addEventListener('click',function(e){
  var el=pick(e.target);if(!el)return;
  e.preventDefault();e.stopPropagation();
  var selector=selOf(el);
  var label=(el.textContent||'').replace(/\\s+/g,' ').trim().slice(0,32);
  window.parent.postMessage({type:'ff-region-selected',selector:selector,tagName:el.tagName.toLowerCase(),label:label},'*');
},true);
})();</script>`;
