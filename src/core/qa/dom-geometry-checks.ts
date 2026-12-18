/**
 * Shared browser-side DOM geometry checks for S2 prototype critique (`visual-qa.ts`)
 * and S5 live app verification (`web-browser-verifier.ts`):
 *  1. Detects visible content elements sliced/clipped by an ancestor's `overflow: hidden/clip` or `contain: paint`.
 *  2. Detects floating `position: absolute/fixed` overlays/badges occluding underlying text/metric/control elements.
 *
 * Exported as a plain JS snippet string so `tsconfig.server.json` (non-DOM lib) compiles cleanly.
 */

export const OVERLAP_AND_CLIP_AUDIT_JS = `(() => {
  const issues = [];
  const add = (m) => { if (m && !issues.includes(m) && issues.length < 4) issues.push(m); };
  const isShown = (el) => {
    if (!el || el.hidden || el.closest('[hidden], [aria-hidden="true"]')) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.15) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 16 && r.height >= 12 && r.right > 0 && r.left < window.innerWidth;
  };
  const isIgnoredOverlay = (el) => Boolean(
    el.closest('header, nav, dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="tooltip"], [role="status"], [data-ff-marquee], .modal, .drawer, .toast, [class*="modal"], [class*="drawer"], [class*="popover"], [class*="dropdown"], [class*="tooltip"], [class*="toast"], [class*="backdrop"], [class*="overlay"]')
  );
  const directText = (el) => {
    let txt = '';
    for (const n of el.childNodes) if (n.nodeType === 3) txt += n.textContent || '';
    return txt.replace(/\\s+/g, ' ').trim();
  };
  const clipText = (el) => (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 20);

  // 1. Detect visible content boxes sliced by a clipping ancestor (overflow: hidden/clip or contain: paint)
  const clipCandidates = Array.from(document.querySelectorAll(
    'div, section, article, aside, p, span, a, button, [class*="badge"], [class*="pill"], [class*="float"], [class*="card"], [class*="cert"], [class*="chip"], [class*="tag"]'
  )).filter((el) => {
    if (!isShown(el)) return false;
    if (el.closest('[data-ff-marquee], [data-ff-marquee-track], .ff-k-mask, svg')) return false;
    const st = getComputedStyle(el);
    if (st.textOverflow === 'ellipsis' || st.position === 'fixed') return false;
    if (st.position !== 'absolute' && !el.matches('[class*="float"], [class*="badge"], [class*="pill"], [class*="cert"], button')) return false;
    const txt = clipText(el);
    return txt.length >= 2 && el.getBoundingClientRect().width >= 40;
  }).slice(0, 60);

  clipLoop: for (const el of clipCandidates) {
    const r = el.getBoundingClientRect();
    let anc = el.parentElement;
    for (let depth = 0; anc && anc !== document.body && anc !== document.documentElement && depth < 8; depth++, anc = anc.parentElement) {
      const ast = getComputedStyle(anc);
      const clipX = ast.overflowX === 'hidden' || ast.overflowX === 'clip' || /\\b(?:paint|strict|content)\\b/.test(ast.contain || '');
      const clipY = ast.overflowY === 'hidden' || ast.overflowY === 'clip' || /\\b(?:paint|strict|content)\\b/.test(ast.contain || '');
      if (!clipX && !clipY) continue;
      const ar = anc.getBoundingClientRect();
      if (ar.width < 40 || ar.height < 24) continue;
      const dxR = clipX ? r.right - ar.right : 0;
      const dxL = clipX ? ar.left - r.left : 0;
      const dyB = clipY ? r.bottom - ar.bottom : 0;
      const dyT = clipY ? ar.top - r.top : 0;
      const maxOver = Math.max(dxR, dxL, dyB, dyT);
      if (maxOver > 4) {
        const tag = anc.tagName.toLowerCase() + (typeof anc.className === 'string' && anc.className.trim() ? '.' + anc.className.trim().split(/\\s+/)[0] : '');
        add(\`元素 "\${clipText(el)}" 被父容器 (\${tag}) 的 overflow:hidden/clip 裁切溢出（超出 \${Math.round(maxOver)}px），请移除负偏移绝对定位或改为正常文档流布局\`);
        break clipLoop;
      }
    }
  }

  // 2. Detect floating position:absolute/fixed badges/cards occluding underlying readable text/metrics
  const overlays = Array.from(document.querySelectorAll('div, aside, span, a, button, p, section, article')).filter((el) => {
    if (!isShown(el) || isIgnoredOverlay(el)) return false;
    const st = getComputedStyle(el);
    if (st.position !== 'absolute' && st.position !== 'fixed') return false;
    const z = Number.parseInt(st.zIndex, 10);
    if (Number.isFinite(z) && z < 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 44 || r.height < 20 || r.width > window.innerWidth * 0.72 || r.height > window.innerHeight * 0.6) return false;
    return clipText(el).length >= 2;
  }).slice(0, 30);

  if (overlays.length) {
    const textLeaves = Array.from(document.querySelectorAll('h1, h2, h3, h4, p, span, a, button, td, th, li, strong, small, label, div')).filter((el) => {
      if (!isShown(el) || el.closest('svg, [data-ff-marquee]')) return false;
      const txt = directText(el);
      if (txt.length < 2) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 16 && r.height >= 10 && r.width < window.innerWidth * 0.85;
    }).slice(0, 260);

    overlapLoop: for (const ov of overlays) {
      const or = ov.getBoundingClientRect();
      for (const leaf of textLeaves) {
        if (ov === leaf || ov.contains(leaf) || leaf.contains(ov)) continue;
        const lr = leaf.getBoundingClientRect();
        const iw = Math.min(or.right, lr.right) - Math.max(or.left, lr.left);
        const ih = Math.min(or.bottom, lr.bottom) - Math.max(or.top, lr.top);
        if (iw < 8 || ih < 6) continue;
        const area = lr.width * lr.height;
        const ratio = area > 0 ? (iw * ih) / area : 0;
        if (ratio >= 0.18) {
          add(\`绝对定位浮层 "\${clipText(ov)}" 与下方内容 "\${directText(leaf).slice(0, 18)}" 发生重叠遮挡（遮挡 \${Math.round(ratio * 100)}%），禁止用 position:absolute 浮标覆盖卡片文本/指标，请改为 Flex/Grid 文档流排版\`);
          break overlapLoop;
        }
      }
    }
  }
  return issues;
})()`;
