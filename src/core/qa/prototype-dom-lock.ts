import fs from 'node:fs';
import path from 'node:path';

export const PROTOTYPE_DOM_LOCK_REL = '.pipeline/design-prototype-lock.json';

export interface PrototypeSegmentedGroupLock {
  idOrClass: string;
  buttonCount: number;
  buttonLabels: string[];
  buttonsWithCountBadge: number;
  outerHasBorderOrBg: boolean;
  innerButtonsBorderless: boolean;
}

export interface PrototypeCollectionLock {
  selector: string;
  rowCount: number;
  hasMediaBadgeSideBySide: boolean;
  hasStackedTitleSubtitle: boolean;
  badgeMaxChars: number;
  sparklineCount: number;
  sparklineDistinctColors: number;
}

export interface PrototypeDomLock {
  capturedAt: string;
  sectionIds: string[];
  readyHiddenIds: string[];
  segmentedGroups: PrototypeSegmentedGroupLock[];
  collections: PrototypeCollectionLock[];
}

export function savePrototypeDomLock(workspacePath: string, lock: PrototypeDomLock): void {
  const abs = path.join(workspacePath, PROTOTYPE_DOM_LOCK_REL);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, JSON.stringify(lock, null, 2), 'utf8');
}

export function loadPrototypeDomLock(workspacePath: string): PrototypeDomLock | null {
  const abs = path.join(workspacePath, PROTOTYPE_DOM_LOCK_REL);
  if (!fs.existsSync(abs)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf8')) as Partial<PrototypeDomLock>;
    if (!parsed || !Array.isArray(parsed.sectionIds)) return null;
    return {
      capturedAt: typeof parsed.capturedAt === 'string' ? parsed.capturedAt : new Date(0).toISOString(),
      sectionIds: parsed.sectionIds.filter((s): s is string => typeof s === 'string'),
      readyHiddenIds: Array.isArray(parsed.readyHiddenIds) ? parsed.readyHiddenIds.filter((s): s is string => typeof s === 'string') : [],
      segmentedGroups: Array.isArray(parsed.segmentedGroups) ? parsed.segmentedGroups : [],
      collections: Array.isArray(parsed.collections) ? parsed.collections : [],
    };
  } catch {
    return null;
  }
}

/**
 * Polls briefly until transient loading skeletons/spinners disappear so S2 & S5
 * audit settled ready UI state rather than racing mock API timers.
 */
export const WAIT_FOR_ASYNC_UI_SETTLE_JS = `(async () => {
  const isBusy = () => {
    const nodes = document.querySelectorAll('[aria-busy="true"], .spinner, .market-skeleton, [class*="skeleton-row"]');
    for (const el of nodes) {
      if (el.hidden || el.closest('[hidden]')) continue;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.05) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 4 && r.height > 4) return true;
    }
    return false;
  };
  await new Promise((r) => setTimeout(r, 120));
  const deadline = Date.now() + 700;
  while (Date.now() < deadline && isBusy()) {
    await new Promise((r) => setTimeout(r, 60));
  }
  await new Promise((r) => setTimeout(r, 40));
})()`;

/**
 * Captures live computed layout & semantic invariants from the settled S2 prototype
 * so S5 verifies faithful reproduction above and below the fold without a VLM key.
 */
export const CAPTURE_PROTOTYPE_DOM_LOCK_JS = `(() => {
  const rgbaAlpha = (s) => {
    const m = String(s || '').match(/rgba?\\(\\s*\\d+\\s*,\\s*\\d+\\s*,\\s*\\d+(?:\\s*,\\s*([\\d.]+))?\\s*\\)/);
    return m ? (m[1] === undefined ? 1 : Number(m[1])) : 0;
  };
  const isVis = (el) => {
    if (!el || el.hidden || el.closest('[hidden]')) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.08) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 4 && r.height >= 4;
  };
  const pickSel = (el) => {
    if (el.id) return '#' + el.id;
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\\s+/).filter((c) => c && !/^(?:is-|has-|js-|ff-p-)/.test(c))
      : [];
    const pref = cls.find((c) => /(?:filter-group|range-tabs|segmented|tabs|body|list|grid|table)/i.test(c)) || cls[0];
    return pref ? ('.' + pref) : el.tagName.toLowerCase();
  };
  const findMediaAndText = (row) => {
    const root = row.tagName === 'TR' ? (row.querySelector('td') || row) : row;
    const candidates = [root, ...Array.from(root.querySelectorAll('div, span')).slice(0, 8)];
    for (const box of candidates) {
      const kids = Array.from(box.children).filter(isVis);
      if (kids.length < 2) continue;
      const first = kids[0];
      const second = kids[1];
      const fr = first.getBoundingClientRect();
      const sr = second.getBoundingClientRect();
      const fTxt = (first.textContent || '').trim();
      const sTxt = (second.textContent || '').trim();
      if (fr.width >= 18 && fr.width <= 60 && fr.height >= 18 && fr.height <= 60 && fTxt.length >= 1 && fTxt.length <= 5 && sTxt.length >= 4) {
        return { first, second, fr, sr, fTxt };
      }
    }
    return null;
  };

  const sectionIds = Array.from(document.querySelectorAll('main section[id]'))
    .filter(isVis)
    .map((s) => s.id)
    .slice(0, 24);

  const readyHiddenIds = [];
  for (const el of Array.from(document.querySelectorAll('main [id], main [role="status"], main [role="alert"]')).slice(0, 64)) {
    if (!el.id) continue;
    const matchesRole = el.getAttribute('role') === 'status' || el.getAttribute('role') === 'alert';
    const matchesName = /(?:feedback|empty|error|loading|skeleton|state|status)/i.test(el.id);
    if (!matchesRole && !matchesName) continue;
    const st = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const hiddenNow = el.hidden || Boolean(el.closest('[hidden]')) || st.display === 'none' || r.height < 4;
    if (hiddenNow && !readyHiddenIds.includes(el.id)) readyHiddenIds.push(el.id);
  }

  const segmentedGroups = [];
  const segSeen = new Set();
  for (const grp of Array.from(document.querySelectorAll('main [role="group"], main [role="tablist"], main .filter-group, main .range-tabs, main [class*="segmented"]')).slice(0, 24)) {
    if (!isVis(grp)) continue;
    const btns = Array.from(grp.querySelectorAll(':scope > button')).filter(isVis);
    if (btns.length < 2 || btns.length > 6) continue;
    const idOrClass = pickSel(grp);
    if (segSeen.has(idOrClass)) continue;
    segSeen.add(idOrClass);
    const gst = getComputedStyle(grp);
    const outerHasBorderOrBg =
      (parseFloat(gst.borderTopWidth) || 0) >= 0.5 ||
      (rgbaAlpha(gst.backgroundColor) > 0.05 && (parseFloat(gst.paddingTop) || 0) >= 2);
    const innerButtonsBorderless = btns.every((b) => (parseFloat(getComputedStyle(b).borderTopWidth) || 0) < 0.5);
    let buttonsWithCountBadge = 0;
    const buttonLabels = btns.map((b) => {
      const txt = (b.textContent || '').replace(/\\s+/g, ' ').trim();
      if (/\\d+$/.test(txt)) buttonsWithCountBadge++;
      return txt.replace(/\\s*\\d+\\s*$/, '').trim();
    });
    segmentedGroups.push({
      idOrClass,
      buttonCount: btns.length,
      buttonLabels,
      buttonsWithCountBadge,
      outerHasBorderOrBg,
      innerButtonsBorderless,
    });
  }

  const collections = [];
  const colSeen = new Set();
  for (const col of Array.from(document.querySelectorAll('main tbody, main [data-ff-stagger-group], main ul, main ol')).slice(0, 24)) {
    if (!isVis(col)) continue;
    const isTbody = col.tagName === 'TBODY';
    const rows = Array.from(col.children).filter((c) => isVis(c) && (isTbody ? c.tagName === 'TR' : true));
    if (rows.length < (isTbody ? 2 : 3)) continue;
    const sparkSvgs = Array.from(col.querySelectorAll('svg')).filter((svg) => {
      if (!isVis(svg)) return false;
      const r = svg.getBoundingClientRect();
      return r.width >= 40 && r.width <= 220 && r.height >= 14 && r.height <= 80 && Boolean(svg.querySelector('polyline, path'));
    });
    const mediaSample = findMediaAndText(rows[0]);
    if (!isTbody && !sparkSvgs.length && !mediaSample) continue;
    const selector = pickSel(col);
    if (colSeen.has(selector)) continue;
    colSeen.add(selector);

    let hasMediaBadgeSideBySide = false;
    let hasStackedTitleSubtitle = false;
    let badgeMaxChars = 0;
    if (mediaSample) {
      const { fr, sr, second } = mediaSample;
      const fMidY = fr.top + fr.height / 2;
      const sMidY = sr.top + sr.height / 2;
      hasMediaBadgeSideBySide = fr.right <= sr.left + 6 && Math.abs(fMidY - sMidY) < 28;
      const textKids = Array.from(second.querySelectorAll(':scope > strong, :scope > span, :scope > p, :scope > small')).filter(isVis);
      if (textKids.length >= 2) {
        const c0 = textKids[0].getBoundingClientRect();
        const c1 = textKids[1].getBoundingClientRect();
        hasStackedTitleSubtitle = c1.top >= c0.bottom - 3;
      }
      for (const r of rows.slice(0, 10)) {
        const m = findMediaAndText(r);
        if (m && m.fTxt.length > badgeMaxChars) badgeMaxChars = m.fTxt.length;
      }
    }

    const colorSet = new Set();
    for (const svg of sparkSvgs) {
      const shape = svg.querySelector('polyline, path');
      if (!shape) continue;
      const rawStroke = shape.getAttribute('stroke') || '';
      const pst = getComputedStyle(shape);
      const eff = rawStroke.toLowerCase() === 'currentcolor' ? pst.color : (pst.stroke && pst.stroke !== 'none' ? pst.stroke : pst.color);
      if (eff) colorSet.add(eff.replace(/\\s+/g, ''));
    }

    collections.push({
      selector,
      rowCount: rows.length,
      hasMediaBadgeSideBySide,
      hasStackedTitleSubtitle,
      badgeMaxChars,
      sparklineCount: sparkSvgs.length,
      sparklineDistinctColors: colorSet.size,
    });
  }

  return {
    capturedAt: new Date().toISOString(),
    sectionIds,
    readyHiddenIds,
    segmentedGroups,
    collections,
  };
})()`;

/**
 * Builds a browser-evaluated JS snippet comparing live S5 DOM against the
 * captured S2 prototype DOM lock (checks above & below the fold).
 */
export function buildProductionLockAuditJs(lock: PrototypeDomLock): string {
  const payload = JSON.stringify(lock);
  return `(() => {
    const lock = ${payload};
    const issues = [];
    const add = (m) => { if (m && !issues.includes(m) && issues.length < 6) issues.push(m); };
    const rgbaAlpha = (s) => {
      const m = String(s || '').match(/rgba?\\(\\s*\\d+\\s*,\\s*\\d+\\s*,\\s*\\d+(?:\\s*,\\s*([\\d.]+))?\\s*\\)/);
      return m ? (m[1] === undefined ? 1 : Number(m[1])) : 0;
    };
    const isVis = (el) => {
      if (!el || el.hidden || el.closest('[hidden]')) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.08) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 4 && r.height >= 4;
    };
    const findMediaAndText = (row) => {
      const root = row.tagName === 'TR' ? (row.querySelector('td') || row) : row;
      const candidates = [root, ...Array.from(root.querySelectorAll('div, span')).slice(0, 8)];
      for (const box of candidates) {
        const kids = Array.from(box.children).filter(isVis);
        if (kids.length < 2) continue;
        const first = kids[0];
        const second = kids[1];
        const fr = first.getBoundingClientRect();
        const sr = second.getBoundingClientRect();
        const fTxt = (first.textContent || '').trim();
        const sTxt = (second.textContent || '').trim();
        if (fr.width >= 18 && fr.width <= 60 && fr.height >= 18 && fr.height <= 60 && fTxt.length >= 1 && fTxt.length <= 5 && sTxt.length >= 4) {
          return { first, second, fr, sr, fTxt };
        }
      }
      return null;
    };

    // 1. Ready-state hidden feedback/empty containers must stay collapsed (no phantom blank gap)
    for (const id of (lock.readyHiddenIds || [])) {
      const el = document.getElementById(id);
      if (!el || !isVis(el)) continue;
      const r = el.getBoundingClientRect();
      if ((el.innerText || '').trim().length === 0 && r.height >= 48) {
        add(\`设计稿就绪态隐藏的空状态/反馈容器 (#\${id}) 在成品中未隐藏且撑开 \${Math.round(r.height)}px 空白区域，请在渲染正常数据时设置 el.hidden = true\`);
      }
    }

    // 2. Segmented pill controls must keep outer container border/bg + borderless inner buttons
    for (const seg of (lock.segmentedGroups || [])) {
      if (!seg.outerHasBorderOrBg || !seg.innerButtonsBorderless) continue;
      const el = document.querySelector(seg.idOrClass);
      if (!el || !isVis(el)) continue;
      const btns = Array.from(el.querySelectorAll(':scope > button')).filter(isVis);
      if (btns.length < 2) continue;
      const gst = getComputedStyle(el);
      const outerLostShell = (parseFloat(gst.borderTopWidth) || 0) < 0.5 &&
        (rgbaAlpha(gst.backgroundColor) <= 0.05 || (parseFloat(gst.paddingTop) || 0) < 2);
      const innerAddedBorder = btns.some((b) => (parseFloat(getComputedStyle(b).borderTopWidth) || 0) >= 0.5);
      if (outerLostShell && innerAddedBorder) {
        add(\`分段切换控件 (\${seg.idOrClass}) 偏离设计稿胶囊样式：设计稿为外层一体边框胶囊 + 内部无边框子按钮，成品将其拆散为独立带边框按钮\`);
      }
    }

    // 3. Collection / table row media layout, stacked title/subtitle, and sparkline semantic color parity
    for (const col of (lock.collections || [])) {
      const el = document.querySelector(col.selector);
      if (!el || !isVis(el)) continue;
      const isTbody = el.tagName === 'TBODY';
      const rows = Array.from(el.children).filter((c) => isVis(c) && (isTbody ? c.tagName === 'TR' : true));
      if (rows.length < 2) continue;

      const mediaSample = findMediaAndText(rows[0]);
      if (mediaSample) {
        if (col.hasMediaBadgeSideBySide && mediaSample.fr.bottom <= mediaSample.sr.top + 4) {
          add(\`列表/表格 (\${col.selector}) 首列徽标与标题偏离设计稿横向并排布局，在成品中变为上下错位堆叠，请复用设计稿媒体行 Flex 类名与结构\`);
        }
        if (col.hasStackedTitleSubtitle) {
          const textKids = Array.from(mediaSample.second.querySelectorAll(':scope > strong, :scope > span, :scope > p, :scope > small')).filter(isVis);
          if (textKids.length >= 2) {
            const c0 = textKids[0].getBoundingClientRect();
            const c1 = textKids[1].getBoundingClientRect();
            if (Math.abs(c0.top - c1.top) < 6) {
              add(\`列表/表格 (\${col.selector}) 主副标题偏离设计稿上下双行层级，在成品中粘连为同一行内联文本\`);
            }
          }
        }
      }

      if (col.sparklineDistinctColors >= 2) {
        const sparkSvgs = Array.from(el.querySelectorAll('svg')).filter((svg) => {
          if (!isVis(svg)) return false;
          const r = svg.getBoundingClientRect();
          return r.width >= 40 && r.width <= 220 && r.height >= 14 && r.height <= 80 && Boolean(svg.querySelector('polyline, path'));
        });
        if (sparkSvgs.length >= 2) {
          const colorSet = new Set();
          for (const svg of sparkSvgs) {
            const shape = svg.querySelector('polyline, path');
            if (!shape) continue;
            const rawStroke = shape.getAttribute('stroke') || '';
            const pst = getComputedStyle(shape);
            const eff = rawStroke.toLowerCase() === 'currentcolor' ? pst.color : (pst.stroke && pst.stroke !== 'none' ? pst.stroke : pst.color);
            if (eff) colorSet.add(eff.replace(/\\s+/g, ''));
          }
          if (colorSet.size <= 1) {
            add(\`列表/表格 (\${col.selector}) 趋势折线图 (Sparkline) 丢失了设计稿的涨跌语义着色（设计稿含 \${col.sparklineDistinctColors} 种涨跌色彩，成品退化为单色灰线）\`);
          }
        }
      }
    }

    return issues;
  })()`;
}
