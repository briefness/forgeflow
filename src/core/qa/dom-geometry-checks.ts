/**
 * Shared browser-side DOM geometry checks for S2 prototype critique (`visual-qa.ts`)
 * and S5 live app verification (`web-browser-verifier.ts`):
 *  1. Detects visible content elements sliced/clipped by an ancestor's `overflow: hidden/clip` or `contain: paint`.
 *  2. Detects floating `position: absolute/fixed` overlays/badges (text or opaque decorative blocks) occluding underlying text/metrics.
 *  3. Detects scrolled-state sticky/fixed navbar transparency, multi-point z-index occlusion, oversized scroll-progress bars, and opaque positioned overlays covering navbar brand/links.
 *
 * Exported as plain JS snippet strings so `tsconfig.server.json` (non-DOM lib) compiles cleanly.
 */

export const SCROLLED_HEADER_AND_PROGRESS_AUDIT_JS = `(() => {
  const issues = [];
  const add = (m) => { if (m && !issues.includes(m) && issues.length < 4) issues.push(m); };
  const rgba = (s) => {
    const m = String(s || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : null;
  };
  const isPainted = (el) => {
    if (!el || el.hidden || el.closest('[hidden]')) return false;
    const st = getComputedStyle(el);
    return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity || '1') >= 0.12;
  };
  const isModalLike = (el) => Boolean(
    el && el.closest('dialog, [role="dialog"], [role="alertdialog"], [role="menu"], .modal, .drawer, .toast, [class*="modal"], [class*="drawer"], [class*="dropdown"], [class*="popover"], [class*="toast"], .mobile-menu')
  );

  // A. Scroll progress bar geometry guard (catches CSS cascade blow-up such as position:fixed + height:100%)
  for (const el of Array.from(document.querySelectorAll('[data-ff-scroll-progress], [class*="scroll-progress"], [class*="reading-progress"], [id*="scroll-progress"]'))) {
    if (!isPainted(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width >= 16 && r.height > 8) {
      add(\`滚动进度条高度异常 (\${Math.round(r.height)}px > 8px，宽 \${Math.round(r.width)}px)，存在样式级联膨胀或定位错层遮挡导航/页面，请限制为 <= 3px 细线且嵌套进度条禁止继承 position: fixed\`);
      break;
    }
  }

  // B. Sticky/fixed top navbar integrity, multi-point z-index, and opaque overlay occlusion (including pointer-events:none)
  const navs = Array.from(document.querySelectorAll('header, nav, [class*="nav"]')).filter((el) => {
    if (!isPainted(el) || isModalLike(el)) return false;
    const st = getComputedStyle(el);
    if (st.position !== 'fixed' && st.position !== 'sticky') return false;
    const r = el.getBoundingClientRect();
    return r.top <= 16 && r.width >= window.innerWidth * 0.6 && r.height >= 36 && r.height <= 130;
  }).slice(0, 2);

  for (const nav of navs) {
    const st = getComputedStyle(nav), c = rgba(st.backgroundColor);
    const navZ = Number.parseInt(st.zIndex, 10) || 0;
    const hasBlur = (st.backdropFilter && st.backdropFilter !== 'none') || (st.webkitBackdropFilter && st.webkitBackdropFilter !== 'none');
    if ((c ? c[3] : 0) < 0.35 && !hasBlur) {
      add('吸顶导航栏在页面滚动后背景透明无底色，导致下方正文卡片与导航文字重叠穿模');
    }
    const nr = nav.getBoundingClientRect();
    for (const frac of [0.12, 0.5, 0.88]) {
      const hit = document.elementFromPoint(Math.round(nr.left + nr.width * frac), Math.round(nr.top + nr.height * 0.5));
      if (hit && !nav.contains(hit) && !hit.contains(nav) && !isModalLike(hit)) {
        add('吸顶导航栏 z-index 层级低于下方滚动内容，滚动时被正文卡片遮挡穿模');
        break;
      }
    }

    const navItems = Array.from(nav.querySelectorAll('a, button, [class*="brand"], [class*="logo"]')).filter((el) => {
      if (!isPainted(el) || isModalLike(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 16 && r.height >= 12 && r.top >= nr.top - 4 && r.bottom <= nr.bottom + 4;
    }).slice(0, 16);
    if (!navItems.length) continue;

    const overlays = Array.from(document.querySelectorAll('div, span, aside, section, p')).filter((el) => {
      if (el === nav || !isPainted(el) || isModalLike(el)) return false;
      const ost = getComputedStyle(el);
      if (ost.position !== 'fixed' && ost.position !== 'absolute') return false;
      const oz = Number.parseInt(ost.zIndex, 10);
      if (Number.isFinite(oz) && oz < 0) return false;
      if (!nav.contains(el) && (Number.isFinite(oz) ? oz : 0) < navZ) return false;
      const or = el.getBoundingClientRect();
      if (or.width < 32 || or.height < 14 || or.bottom <= nr.top + 4 || or.top >= nr.bottom - 4) return false;
      const bg = rgba(ost.backgroundColor);
      if (ost.pointerEvents === 'none' && parseFloat(ost.opacity || '1') <= 0.45 && (bg ? bg[3] : 0) < 0.15) return false;
      const hasBg = (bg ? bg[3] : 0) >= 0.35 || Boolean(ost.backgroundImage && ost.backgroundImage !== 'none');
      return hasBg;
    }).slice(0, 24);

    navOverlayLoop: for (const ov of overlays) {
      const or = ov.getBoundingClientRect(), ost = getComputedStyle(ov), oz = Number.parseInt(ost.zIndex, 10);
      for (const item of navItems) {
        if (ov === item || ov.contains(item) || item.contains(ov)) continue;
        if (ost.position !== 'fixed' && (!Number.isFinite(oz) || oz <= 0) && (ov.compareDocumentPosition(item) & 4)) continue;
        const ir = item.getBoundingClientRect();
        const iw = Math.min(or.right, ir.right) - Math.max(or.left, ir.left);
        const ih = Math.min(or.bottom, ir.bottom) - Math.max(or.top, ir.top);
        if (iw < 10 || ih < 8) continue;
        const area = ir.width * ir.height;
        if (area > 0 && (iw * ih) / area >= 0.25) {
          const tag = ov.tagName.toLowerCase() + (ov.hasAttribute('data-ff-scroll-progress') ? '[data-ff-scroll-progress]' : typeof ov.className === 'string' && ov.className.trim() ? '.' + ov.className.trim().split(/\\s+/)[0] : '');
          const label = (item.textContent || item.getAttribute('aria-label') || '导航项').replace(/\\s+/g, ' ').trim().slice(0, 18);
          add(\`顶部导航区域存在不透明定位浮层 (\${tag}, \${Math.round(or.width)}×\${Math.round(or.height)}px) 遮挡导航内容 "\${label}"，请检查 z-index 层级与定位范围\`);
          break navOverlayLoop;
        }
      }
    }
  }
  return issues;
})()`;

export const OVERLAP_AND_CLIP_AUDIT_JS = `(() => {
  const issues = [];
  const add = (m) => { if (m && !issues.includes(m) && issues.length < 4) issues.push(m); };
  const rgba = (s) => {
    const m = String(s || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : null;
  };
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

  // 1b. Card / panel vertical self-clipping (e.g. .ff-3d-card-accent misapplied onto a content card)
  for (const el of Array.from(document.querySelectorAll('[class*="card"], [data-ff-3d-card], article, [class*="panel"]')).slice(0, 40)) {
    if (!isShown(el) || el.closest('[data-ff-marquee], .ff-k-mask')) continue;
    const st = getComputedStyle(el);
    if (st.overflowY !== 'hidden' && st.overflowY !== 'clip') continue;
    if (st.webkitLineClamp && st.webkitLineClamp !== 'none') continue;
    if (el.clientHeight < 40 || el.scrollHeight <= el.clientHeight + 18) continue;
    const er = el.getBoundingClientRect();
    const clippedChild = Array.from(el.children).some((ch) => {
      if (!isShown(ch)) return false;
      const cr = ch.getBoundingClientRect();
      if (cr.bottom <= er.bottom + 8) return false;
      return (ch.textContent || '').trim().length >= 2 || Boolean(ch.matches?.('svg, canvas') || ch.querySelector?.('svg, canvas'));
    });
    if (clippedChild) {
      const label = el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/)[0] : '');
      add(\`卡片/容器 (\${label}) 发生垂直内容裁切溢出（scrollHeight \${Math.round(el.scrollHeight)}px > clientHeight \${Math.round(el.clientHeight)}px），导致底部图表或指标被截断，请检查是否误套固定高度/overflow:hidden 或画布类 .ff-3d-card-accent\`);
      break;
    }
  }

  // 1c. Content card mask-image vignette blackout
  for (const el of Array.from(document.querySelectorAll('[class*="card"], [data-ff-3d-card], article, section, main')).slice(0, 40)) {
    if (!isShown(el) || el.closest('[data-ff-marquee], .ff-k-mask')) continue;
    if ((el.innerText || '').trim().length < 8) continue;
    if (el.children.length === 1 && el.firstElementChild?.tagName === 'CANVAS') continue;
    const st = getComputedStyle(el);
    const mask = st.maskImage || st.webkitMaskImage || 'none';
    if (mask && mask !== 'none') {
      const label = el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/)[0] : '');
      add(\`内容卡片 (\${label}) 误挂载了 mask-image 渐隐遮罩，导致文本与边角发暗裁切（.ff-3d-card-accent / .ff-3d-ambient-bg 仅可用于纯 <canvas> 包裹容器）\`);
      break;
    }
  }

  // 2. Detect floating position:absolute/fixed badges/cards or opaque foreground blocks occluding underlying readable text/metrics
  const overlays = Array.from(document.querySelectorAll('div, aside, span, a, button, p, section, article')).filter((el) => {
    if (!el || el.hidden || el.closest('[hidden]') || isIgnoredOverlay(el)) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.15) return false;
    if (st.position !== 'absolute' && st.position !== 'fixed') return false;
    const z = Number.parseInt(st.zIndex, 10);
    if (Number.isFinite(z) && z < 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 44 || r.height < 20 || r.width > window.innerWidth * 0.72 || r.height > window.innerHeight * 0.6 || r.right <= 0 || r.left >= window.innerWidth) return false;
    const hasText = !el.closest('[aria-hidden="true"]') && clipText(el).length >= 2;
    if (hasText) return true;
    const bg = rgba(st.backgroundColor);
    const isOpaqueForeground = (bg ? bg[3] : 0) >= 0.45 && (st.position === 'fixed' || (Number.isFinite(z) && z > 0));
    return isOpaqueForeground;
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
          const ovLabel = clipText(ov) || (ov.tagName.toLowerCase() + (typeof ov.className === 'string' && ov.className.trim() ? '.' + ov.className.trim().split(/\\s+/)[0] : ''));
          add(\`绝对定位浮层 "\${ovLabel}" 与下方内容 "\${directText(leaf).slice(0, 18)}" 发生重叠遮挡（遮挡 \${Math.round(ratio * 100)}%），禁止用 position:absolute/fixed 浮标覆盖卡片文本/指标，请改为 Flex/Grid 文档流排版\`);
          break overlapLoop;
        }
      }
    }
  }
  // 3. Native form control theme parity check (color-scheme & unstyled light <select> on dark pages)
  const lumOf = (c) => {
    if (!c || c[3] < 0.15) return null;
    const ch = c.slice(0, 3).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const bodyLum = lumOf(rgba(getComputedStyle(document.body).backgroundColor)) ?? lumOf(rgba(getComputedStyle(document.documentElement).backgroundColor));
  if (bodyLum !== null) {
    const nativeWidgetSel = 'select, input[type="date"], input[type="time"], input[type="datetime-local"], input[type="month"], input[type="week"], input[type="checkbox"], input[type="radio"], input[type="range"]';
    const formCtrls = Array.from(document.querySelectorAll(nativeWidgetSel)).filter((el) => {
      if (!el || el.hidden || el.closest('[hidden]')) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden';
    }).slice(0, 24);
    for (const ctrl of formCtrls) {
      const st = getComputedStyle(ctrl);
      const cs = String(st.colorScheme || '').toLowerCase();
      if (bodyLum < 0.25 && !cs.includes('dark')) {
        add('深色主题页面中的原生表单控件 (<select>/日期/勾选框) 未声明 color-scheme: dark，导致系统下拉框/日期选择器弹出亮色面板与主题割裂，请在 :root 设置 color-scheme: dark 并使用主题表面色令牌');
        break;
      }
      if (bodyLum > 0.72 && cs === 'dark') {
        add('浅色主题页面中的原生表单控件被错误声明为 color-scheme: dark，导致系统控件极性与浅色主题冲突');
        break;
      }
      if (ctrl.tagName === 'SELECT' && !ctrl.classList.contains('ff-select-native-proxy') && parseFloat(st.opacity || '1') > 0.2) {
        const selLum = lumOf(rgba(st.backgroundColor));
        const pLum = ctrl.parentElement ? lumOf(rgba(getComputedStyle(ctrl.parentElement).backgroundColor)) : null;
        if (bodyLum < 0.25 && selLum !== null && selLum > 0.78 && (pLum === null || pLum < 0.3)) {
          add('深色页面中的下拉框 <select> 仍使用默认亮白背景，与暗色主题严重割裂，请使用 .ff-select 及主题表面/文字令牌统一样式');
          break;
        }
      }
    }
  }
  // 4. Unauthorized/misplaced absolute <canvas> occluding captions or preserve-3d scenes
  for (const cv of Array.from(document.querySelectorAll('canvas')).slice(0, 8)) {
    if (!isShown(cv)) continue;
    const cst = getComputedStyle(cv);
    if (cst.position !== 'absolute' && cst.position !== 'fixed') continue;
    const cr = cv.getBoundingClientRect(), cz = Number.parseInt(cst.zIndex, 10);
    const parentStage = cv.parentElement;
    if (parentStage && !cv.hasAttribute('data-ff-webgl') && !cv.hasAttribute('data-ff-globe') && Number.isFinite(cz) && cz > 0) {
      if (parentStage.querySelector('[style*="preserve-3d"]') || Array.from(parentStage.children).some((ch) => ch !== cv && getComputedStyle(ch).transformStyle === 'preserve-3d')) {
        add(\`非声明式定位画布 (<canvas>, z-index=\${cz}) 盖在 CSS 3D (preserve-3d) 场景正上方，遮挡并压扁原有 3D 视觉\`);
        break;
      }
    }
    const stageRoot = cv.closest('[data-ff-3d-stage], section, header') || cv.parentElement;
    if (stageRoot && cr.width >= 120 && cr.height >= 80) {
      for (const cap of Array.from(stageRoot.querySelectorAll('[class*="caption"], [class*="orbit-top"], figcaption, small')).slice(0, 12)) {
        if (!isShown(cap) || cap.contains(cv) || cv.contains(cap)) continue;
        const lr = cap.getBoundingClientRect();
        const iw = Math.min(cr.right, lr.right) - Math.max(cr.left, lr.left);
        const ih = Math.min(cr.bottom, lr.bottom) - Math.max(cr.top, lr.top);
        if (iw > 12 && ih > 6 && (iw * ih) / Math.max(1, lr.width * lr.height) >= 0.2) {
          add(\`绝对定位 <canvas> 遮挡了说明文字 "\${clipText(cap)}"，请调整画布层级或移除未授权 WebGL 叠加\`);
          break;
        }
      }
    }
  }
  // 5. Desktop hamburger button leakage alongside horizontal navbar
  if (window.innerWidth >= 1024) {
    for (const nav of Array.from(document.querySelectorAll('header, nav')).slice(0, 3)) {
      if (!isShown(nav)) continue;
      const visibleLinks = Array.from(nav.querySelectorAll('nav a, [class*="nav-links"] a')).filter((a) => isShown(a) && (a.textContent || '').trim().length > 0).length;
      if (visibleLinks < 3) continue;
      const toggle = Array.from(nav.querySelectorAll('.nav-toggle, [class*="hamburger"], button[aria-label*="导航菜单"]')).find((b) => isShown(b));
      if (toggle) {
        add('桌面宽屏 (>=1024px) 顶部导航栏已展示水平菜单，但移动端汉堡按钮 (.nav-toggle) 仍同时可见，请在桌面端保持 display: none');
        break;
      }
    }
  }
  // 6. Horizontal toolbar wrapping / vertical midline misalignment
  if (window.innerWidth >= 900) {
    for (const bar of Array.from(document.querySelectorAll('[class*="toolbar"], [class*="filter-bar"]')).slice(0, 6)) {
      if (!isShown(bar)) continue;
      for (const lbl of Array.from(bar.querySelectorAll('label')).slice(0, 6)) {
        const inp = lbl.querySelector('input, select');
        if (!inp || !isShown(inp)) continue;
        const lr = lbl.getBoundingClientRect(), ir = inp.getBoundingClientRect();
        if (lr.height > ir.height + 10) {
          add(\`工具栏输入框标签发生异常断行膨胀 (label 高 \${Math.round(lr.height)}px vs input 高 \${Math.round(ir.height)}px)，请检查图标占位标签是否未脱离文档流\`);
          break;
        }
      }
      const ctrls = Array.from(bar.querySelectorAll('input:not([type="hidden"]), .ff-select-wrap, select:not(.ff-select-native-proxy), [role="group"], [role="tablist"], [class*="filter-group"], [class*="segment"], button')).filter((el) => {
        if (!isShown(el)) return false;
        if (el.tagName === 'BUTTON') {
          const grp = el.closest('[role="group"], [role="tablist"], [class*="filter-group"], [class*="range-tabs"], [class*="segment"], [class*="tabs"]');
          if (grp && bar.contains(grp) && grp !== bar) return false;
        }
        const h = el.getBoundingClientRect().height;
        return h >= 28 && h <= 64;
      });
      if (ctrls.length >= 2) {
        const centers = ctrls.map((el) => { const r = el.getBoundingClientRect(); return { el, cy: r.top + r.height / 2, top: r.top, bot: r.bottom }; });
        const maxDelta = Math.max(...centers.map((c) => c.cy)) - Math.min(...centers.map((c) => c.cy));
        const hasOverlapRow = centers.every((c) => c.top < centers[0].bot && c.bot > centers[0].top);
        if (hasOverlapRow && maxDelta > 8) {
          add(\`水平工具栏同行控件垂直未对齐（顶层控件中心线最大偏差 \${Math.round(maxDelta)}px > 8px），请在工具栏容器启用 align-items: center（保持分段胶囊内部无边框子按钮结构不变）\`);
          break;
        }
      }
    }
  }
  // 7. Phantom empty void containers (uncollapsed min-height feedback/empty placeholders)
  for (const el of Array.from(document.querySelectorAll('main div, main section, main aside')).slice(0, 180)) {
    if (!isShown(el) || el.closest('[aria-hidden="true"]')) continue;
    const st = getComputedStyle(el);
    if (st.position === 'fixed' || st.position === 'absolute') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 180 || r.height < 88) continue;
    const idAndCls = (el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '');
    if (/(?:visual|canvas|stage|ambient|chart|donut|ring|orb|globe|spacer|backdrop|divider|skeleton)/i.test(idAndCls)) continue;
    if ((el.innerText || '').trim().length > 0) continue;
    if (el.querySelector('svg, canvas, img, video, picture, iframe, input, button, select, textarea, table, hr')) continue;
    const hasVisibleChild = Array.from(el.children).some((ch) => {
      const cr = ch.getBoundingClientRect();
      return cr.width >= 8 && cr.height >= 8;
    });
    if (!hasVisibleChild) {
      const label = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/)[0] : '');
      add(\`检测到空白占位容器 (\${label}, \${Math.round(r.width)}×\${Math.round(r.height)}px) 无任何内容却撑开大面积空白，反馈/空状态容器在无内容时必须设置 hidden 或 :empty { display: none }\`);
      break;
    }
  }
  // 8a. Jammed inline sibling text with 0-1px gap between distinct hierarchy tokens
  const leadPunctRe = /^[\\s·•|/,:;—–\\-()（）【】\\[\\]°%/+]/;
  const trailPunctRe = /[\\s·•|/,:;—–\\-()（）【】\\[\\]°%+↑↓↗↘→]$/;
  jamLoop: for (const box of Array.from(document.querySelectorAll('td, li, [class*="cell"], [class*="copy"], [class*="name"], [class*="ident"], [class*="item"]')).slice(0, 140)) {
    if (!isShown(box) || box.closest('h1, h2, .brand, [class*="logo"], [aria-hidden="true"]')) continue;
    const kids = Array.from(box.children).filter((ch) => /^(?:STRONG|SPAN|B|EM|SMALL|A)$/.test(ch.tagName) && isShown(ch));
    if (kids.length < 2) continue;
    for (let i = 0; i < kids.length - 1; i++) {
      const a = kids[i], b = kids[i + 1];
      let hasTextBetween = false;
      for (let n = a.nextSibling; n && n !== b; n = n.nextSibling) {
        if (n.nodeType === 3 && (n.textContent || '').trim().length > 0) { hasTextBetween = true; break; }
      }
      if (hasTextBetween) continue;
      const ta = (a.textContent || '').replace(/\\s+/g, ' ').trim();
      const tb = (b.textContent || '').replace(/\\s+/g, ' ').trim();
      if (ta.length < 2 || tb.length < 2 || trailPunctRe.test(ta) || leadPunctRe.test(tb)) continue;
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      if (Math.abs(ra.top - rb.top) >= 8 || rb.left - ra.right >= 2 || rb.left < ra.left) continue;
      const sa = getComputedStyle(a), sb = getComputedStyle(b);
      const diffWeight = Math.abs((parseFloat(sa.fontWeight) || 400) - (parseFloat(sb.fontWeight) || 400)) >= 150;
      const diffColor = sa.color !== sb.color;
      const diffSize = Math.abs((parseFloat(sa.fontSize) || 14) - (parseFloat(sb.fontSize) || 14)) >= 1.5;
      if (diffWeight || diffColor || diffSize) {
        add(\`检测到主副层级文本紧贴粘连无间距 ("\${ta.slice(0, 14)}" 与 "\${tb.slice(0, 16)}" 间距 0px)，请使用 display:block 上下分行或 flex + gap 分隔\`);
        break jamLoop;
      }
    }
  }
  // 8b. Broken display:block stacked media badge cell in tables
  for (const td of Array.from(document.querySelectorAll('td')).slice(0, 60)) {
    if (!isShown(td)) continue;
    const tdr = td.getBoundingClientRect();
    if (tdr.width < 150) continue;
    const wrap = Array.from(td.children).find((ch) => ch.tagName === 'DIV' && isShown(ch) && ch.children.length === 2);
    if (!wrap) continue;
    const wst = getComputedStyle(wrap);
    if (wst.display !== 'block') continue;
    const badge = wrap.children[0], txtEl = wrap.children[1];
    if (!isShown(badge) || !isShown(txtEl)) continue;
    const br = badge.getBoundingClientRect(), tr = txtEl.getBoundingClientRect();
    const bTxt = (badge.textContent || '').trim(), tTxt = (txtEl.textContent || '').trim();
    if (br.width >= 18 && br.width <= 56 && br.height >= 18 && br.height <= 56 && bTxt.length <= 5 && tTxt.length >= 4 && br.bottom <= tr.top + 4) {
      const wrapLabel = 'div' + (typeof wrap.className === 'string' && wrap.className.trim() ? '.' + wrap.className.trim().split(/\\s+/)[0] : '');
      add(\`表格单元格内的图标徽标与标题容器 (\${wrapLabel}) 为 display:block，导致徽标与文字上下错位堆叠，请改为 display:flex; align-items:center; gap:10px~12px（或直接复用设计稿类名）\`);
      break;
    }
  }
  // 9a. Broken <table> layout (flex/grid override, thead/tbody desync, partial-width empty void)
  if (window.innerWidth >= 900) {
    for (const tbl of Array.from(document.querySelectorAll('table')).slice(0, 6)) {
      if (!isShown(tbl)) continue;
      const tst = getComputedStyle(tbl);
      if (tst.display !== 'table') {
        add(\`表格 <table> 被错误覆盖为 display:\${tst.display}（禁止把 flex/grid 容器类直接套在 <table> 上），会导致表头与表体错列并产生大面积右侧空白\`);
        break;
      }
      const tr = tbl.getBoundingClientRect();
      const thead = tbl.querySelector('thead');
      const tbody = tbl.querySelector('tbody');
      if (thead && tbody && isShown(thead) && isShown(tbody)) {
        const thr = thead.getBoundingClientRect(), tbr = tbody.getBoundingClientRect();
        if (Math.abs(thr.width - tbr.width) > 24) {
          add(\`表格 <thead>（\${Math.round(thr.width)}px）与 <tbody>（\${Math.round(tbr.width)}px）宽度不一致，存在列错位或空白断层\`);
          break;
        }
      }
      const colCount = Math.max(
        tbl.querySelectorAll('thead th').length,
        tbl.querySelector('tbody tr')?.children.length || 0
      );
      const pr = tbl.parentElement?.getBoundingClientRect();
      if (colCount >= 4 && pr && pr.width >= 600 && tr.width < pr.width * 0.72) {
        add(\`多列表格宽度坍缩（\${Math.round(tr.width)}px / 容器 \${Math.round(pr.width)}px），右侧出现大面积异常留白，请确认表格保持 display: table; width: 100%\`);
        break;
      }
    }
  }
  // 9b. Displaced leading search/input icon or orphaned select chevron outside control border
  for (const wrap of Array.from(document.querySelectorAll('label, [class*="search"], [class*="select"], [class*="input-wrap"], [class*="field"]')).slice(0, 24)) {
    if (!isShown(wrap)) continue;
    const inp = wrap.querySelector('input[type="text"], input[type="search"], input[type="email"], input[type="url"], input:not([type])');
    if (inp && isShown(inp)) {
      const ist = getComputedStyle(inp);
      if (parseFloat(ist.paddingLeft) >= 28) {
        const ir = inp.getBoundingClientRect();
        for (const ic of Array.from(wrap.querySelectorAll('[data-ff-icon], [data-icon], svg, i')).slice(0, 4)) {
          if (!isShown(ic) || inp.contains(ic) || ic.closest('.ff-select-caret, .ff-select-wrap')) continue;
          const icr = ic.getBoundingClientRect();
          const vOverlap = Math.min(icr.bottom, ir.bottom) - Math.max(icr.top, ir.top);
          if (vOverlap >= 4 && icr.right <= ir.left + 2) {
            add('输入框前置图标（如搜索放大镜）被挤出输入框边框外侧，请检查图标定位（position: absolute）及包裹器样式是否被覆盖');
            break;
          }
        }
      }
    }
    const sel = wrap.querySelector('.ff-select-display, select:not(.ff-select-native-proxy)');
    if (sel && isShown(sel)) {
      const sr = sel.getBoundingClientRect();
      for (const ic of Array.from(wrap.querySelectorAll('[data-ff-icon], [data-icon], svg, i')).slice(0, 4)) {
        if (!isShown(ic) || sel.contains(ic) || ic.closest('.ff-select-caret')) continue;
        const icr = ic.getBoundingClientRect();
        const vOverlap = Math.min(icr.bottom, sr.bottom) - Math.max(icr.top, sr.top);
        if (vOverlap >= 4 && icr.left >= sr.right - 2) {
          add('下拉框 <select> 右侧箭头图标溢出至控件边框外侧，请确认包裹器与 .ff-select-wrap 宽度及图标绝对定位对齐');
          break;
        }
      }
    }
  }
  // 10. Mobile / Mini-Program bottom TabBar must stay anchored flush to viewport bottom
  if (window.innerWidth <= 500 && window.innerHeight >= 480) {
    const tabCandidates = Array.from(document.querySelectorAll('nav[role="tablist"], .tabbar, .tab-bar, .bottom-nav, .bottom-bar, [class*="tabbar"], [class*="bottom-nav"]'));
    for (const bar of tabCandidates) {
      if (!isShown(bar) || bar.closest('header, dialog, [role="dialog"], .sheet, .drawer, .modal')) continue;
      const items = Array.from(bar.querySelectorAll('button, a, [role="tab"]')).filter((it) => isShown(it));
      if (items.length < 2) continue;
      const br = bar.getBoundingClientRect();
      if (br.width < window.innerWidth * 0.7 || br.height < 36 || br.height > 128) continue;
      if (br.top < 48) continue;
      const gapBelow = window.innerHeight - br.bottom;
      if (gapBelow > 6) {
        add(\`移动端底部导航栏 (TabBar) 未紧贴视口最底部（底边悬空 \${Math.round(gapBelow)}px），请使用 position: fixed; bottom: 0 或全高 Flex 布局（display:flex; flex-direction:column; min-height:100dvh + main { flex:1 0 auto } + margin-top:auto）确保无论内容长短均始终居底\`);
        break;
      }
      // 10b. Detect below-TabBar overflow or leaked closed bottom sheets
      const barPos = getComputedStyle(bar).position;
      const docH = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
      if (barPos !== 'fixed' && barPos !== 'sticky' && docH > br.bottom + 24) {
        add(\`移动端底部导航栏 (TabBar) 下方仍有内容或关闭态抽屉外溢（文档高度 \${Math.round(docH)}px > 导航底边 \${Math.round(br.bottom)}px），请给外层壳 .ff-shell 设置 height: 100dvh; overflow: hidden 并让内部 main 独立滚动\`);
        break;
      }
      const sheets = Array.from(document.querySelectorAll('.ff-sheet, .sheet, .bottom-sheet, [role="dialog"], [data-ff-spring-sheet]'));
      for (const sh of sheets) {
        if (sh.classList.contains('open') || sh.classList.contains('is-open') || sh.hasAttribute('open')) continue;
        if (!isShown(sh)) continue;
        const sr = sh.getBoundingClientRect();
        if (sr.top >= br.bottom - 4 && sr.height >= 24) {
          let clipped = false;
          let anc = sh.parentElement;
          while (anc && anc !== document.documentElement) {
            const ast = getComputedStyle(anc);
            if (ast.overflow === 'hidden' || ast.overflowY === 'hidden' || ast.overflow === 'clip' || ast.overflowY === 'clip') {
              clipped = true;
              break;
            }
            anc = anc.parentElement;
          }
          if (!clipped) {
            add(\`移动端底部导航栏 (TabBar) 下方检测到未裁切的关闭态抽屉/弹窗外溢（起始 y=\${Math.round(sr.top)}px），请给外层壳 .ff-shell 设置 height: 100dvh; overflow: hidden 并让内部 main 独立滚动\`);
            break;
          }
        }
      }
    }
  }
  return issues;
})()`;

export function buildSectionPolarityAndCanvasAuditJs(options?: { allowInvertedSections?: boolean }): string {
  const allowInverted = Boolean(options?.allowInvertedSections);
  return `(() => {
  const issues = [];
  const allowInverted = ${allowInverted ? 'true' : 'false'};
  const rgba = (s) => {
    if (!s) return null;
    const m = String(s).match(/rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,/\\s]+([\\d.]+))?/i);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : null;
  };
  const lumOf = (c) => {
    if (!c) return null;
    const f = (v) => { const n = v / 255; return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const isShown = (el) => {
    if (!el || el.hidden || el.closest('[hidden]')) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.15) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 32 && r.height >= 32;
  };

  // 1. Whole-page section polarity consistency gate
  if (!allowInverted) {
    const bodyBg = rgba(getComputedStyle(document.body).backgroundColor);
    const htmlBg = rgba(getComputedStyle(document.documentElement).backgroundColor);
    const rootLum = (bodyBg && bodyBg[3] >= 0.7 ? lumOf(bodyBg) : null) ?? (htmlBg && htmlBg[3] >= 0.7 ? lumOf(htmlBg) : null);
    if (rootLum !== null) {
      const vw = window.innerWidth || 1280;
      const blocks = Array.from(document.querySelectorAll('main > section, body > section, main > div, footer'));
      for (const el of blocks) {
        if (!isShown(el) || el.matches('header, nav, dialog, [role="dialog"], pre, code, .modal, .drawer')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < vw * 0.75 || r.height < 220) continue;
        const bg = rgba(getComputedStyle(el).backgroundColor);
        if (!bg || bg[3] < 0.75) continue;
        const secLum = lumOf(bg);
        if (secLum === null) continue;
        if (rootLum >= 0.45 && secLum <= 0.14) {
          issues.push(\`[SECTION_POLARITY_BREAK] 浅色页面中检测到全宽反色深色区块 (<\${el.tagName.toLowerCase()}\${el.id ? '#' + el.id : ''}> 亮度 \${secLum.toFixed(2)} vs 页面底色 \${rootLum.toFixed(2)}，宽 \${Math.round(r.width)}px × 高 \${Math.round(r.height)}px)，造成突兀的黑白拼接割裂；请统一使用同极性 --ff-surface-1 / --ff-surface-2 / --ff-surface-elevated 表面层级\`);
          break;
        }
        if (rootLum <= 0.16 && secLum >= 0.72) {
          issues.push(\`[SECTION_POLARITY_BREAK] 深色页面中检测到刺眼的全宽反色亮白区块 (<\${el.tagName.toLowerCase()}\${el.id ? '#' + el.id : ''}> 亮度 \${secLum.toFixed(2)} vs 页面底色 \${rootLum.toFixed(2)}，宽 \${Math.round(r.width)}px × 高 \${Math.round(r.height)}px)，破坏深色视觉一致性；请统一使用同极性 --ff-surface-1 / --ff-surface-2 / --ff-surface-elevated 表面层级\`);
          break;
        }
      }
    }
  }

  // 2. 3D / WebGL canvas rendered pixel vitality gate
  const canvases = Array.from(document.querySelectorAll('canvas[data-ff-webgl], canvas[data-ff-globe], canvas[data-ff-scene]'));
  const vitality = [];
  for (const cv of canvases) {
    if (!isShown(cv)) continue;
    const r = cv.getBoundingClientRect();
    if (r.width < 64 || r.height < 64) continue;
    const label = cv.getAttribute('data-ff-webgl') || (cv.hasAttribute('data-ff-scene') ? 'declarative-scene' : 'globe');
    if (!cv.dataset.ffRenderer) {
      issues.push(\`[CANVAS_3D_UNMOUNTED] 3D 画布 (\${label}) 未完成渲染器初始化挂载\`);
      continue;
    }
    if (typeof cv.__ffSampleVitality === 'function') {
      try {
        const s = cv.__ffSampleVitality();
        if (s && typeof s.nonTransparentRatio === 'number' && typeof s.luminanceStdDev === 'number') {
          vitality.push({ label, renderer: s.renderer || cv.dataset.ffRenderer, ...s });
          if (s.nonTransparentRatio < 0.04) {
            issues.push(\`[CANVAS_3D_EMPTY] 3D 画布 (\${label}) 实测非透明像素占比仅 \${(s.nonTransparentRatio * 100).toFixed(1)}% (<4%)，疑似渲染空屏或被过度压暗\`);
          } else if (s.luminanceStdDev < 0.022) {
            issues.push(\`[CANVAS_3D_LOW_CONTRAST] 3D 画布 (\${label}) 画面亮度方差过低 (\${s.luminanceStdDev.toFixed(3)} < 0.022)，呈一片白雾/纯黑缺乏立体光影层次\`);
          }
        }
      } catch {}
    }
  }
  // 3. CSS 3D preserve-3d + backdrop-filter blur Z-plane clipping guard
  for (const stage of Array.from(document.querySelectorAll('[style*="perspective"], main section, main div')).slice(0, 48)) {
    if (!isShown(stage)) continue;
    const sst = getComputedStyle(stage);
    if (!sst.perspective || sst.perspective === 'none') continue;
    const p3d = Array.from(stage.querySelectorAll('*')).find((el) => {
      if (!isShown(el)) return false;
      const es = getComputedStyle(el);
      return es.transformStyle === 'preserve-3d' || String(es.transform || '').startsWith('matrix3d(');
    });
    if (!p3d) continue;
    const pr = p3d.getBoundingClientRect();
    if (pr.width < 80 || pr.height < 80) continue;
    const blurSibling = Array.from(stage.children).find((ch) => {
      if (!isShown(ch) || ch === p3d || ch.contains(p3d) || p3d.contains(ch)) return false;
      const cs = getComputedStyle(ch);
      const bf = String(cs.backdropFilter || cs.webkitBackdropFilter || '');
      if (!/blur\\(/i.test(bf)) return false;
      if (cs.position !== 'absolute' && cs.position !== 'fixed') return false;
      const cr = ch.getBoundingClientRect();
      const iw = Math.min(pr.right, cr.right) - Math.max(pr.left, cr.left);
      const ih = Math.min(pr.bottom, cr.bottom) - Math.max(pr.top, cr.top);
      return iw > 0 && ih > 0 && (iw * ih) / Math.max(1, pr.width * pr.height) >= 0.25;
    });
    if (blurSibling) {
      issues.push('[CSS_3D_BACKDROP_BLUR_CLIP] 3D 舞台容器内同时存在 perspective/preserve-3d 卡片与同级 backdrop-filter: blur 背景层，Chrome 合成器在卡片旋转入负 Z 轴时会把卡片主体糊成毛玻璃白雾；请移除背景层的 backdrop-filter: blur（改用纯渐变+阴影），或将 perspective 仅隔离在卡片栈内部');
      break;
    }
  }
  return { issues, vitality };
})()`;
}
