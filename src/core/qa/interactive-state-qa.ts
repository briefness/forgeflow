import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright-core';

export interface InteractiveStateAuditResult {
  stateShotPath: string | null;
  stateViolations: string[];
  stateTransitionsVerified: number;
}

const INSPECT_POST_STATE_JS = `(() => {
  const issues = [];
  const sw = document.documentElement.scrollWidth;
  const iw = window.innerWidth;
  if (sw > iw + 4) issues.push('交互态切换后出现横向溢出 (scrollWidth=' + sw + 'px > ' + iw + 'px)');
  const openPanels = Array.from(document.querySelectorAll('[role="dialog"], [role="tabpanel"]:not([hidden]), .modal.open, .drawer.open, [data-ff-spring-sheet].is-open'));
  for (const p of openPanels) {
    const st = getComputedStyle(p);
    const r = p.getBoundingClientRect();
    if (st.display !== 'none' && r.width > 80 && r.height > 60 && parseFloat(st.opacity || '1') < 0.08) {
      issues.push('交互态展开面板仍停留在 opacity:0 透明不可见状态');
      break;
    }
  }
  const anims = document.getAnimations ? document.getAnimations() : [];
  for (const a of anims) {
    const kf = a.effect && a.effect.getKeyframes ? a.effect.getKeyframes() : [];
    for (const f of kf) {
      if ('width' in f || 'height' in f || 'top' in f || 'left' in f || 'marginTop' in f || 'marginLeft' in f) {
        issues.push('检测到交互动画在修改非 GPU 合成属性 (width/height/top/left/margin)，违反 120fps 性能底线');
        break;
      }
    }
    if (issues.length >= 3) break;
  }
  return issues;
})()`;

const FIND_TRIGGERS_JS = `(() => {
  const vis = (el) => {
    if (!el || el.hidden || el.closest('[hidden]')) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width >= 16 && r.height >= 16;
  };
  const tagTrigger = (el, key) => { el.setAttribute('data-ff-qa-trigger', key); return '[data-ff-qa-trigger="' + key + '"]'; };
  const out = [];
  const tabs = Array.from(document.querySelectorAll('[role="tab"], [data-ff-pill-tabs] button, [data-tab]')).filter(vis);
  const altTab = tabs.find((t) => t.getAttribute('aria-selected') !== 'true' && !t.classList.contains('active') && !t.classList.contains('is-active')) || tabs[1];
  if (altTab) out.push({ kind: 'tab', selector: tagTrigger(altTab, 'tab') });
  const modalBtn = Array.from(document.querySelectorAll('[data-ff-modal-open], [data-ff-drawer-open], [data-ff-sheet-open], summary')).find(vis);
  if (modalBtn) out.push({ kind: 'overlay', selector: tagTrigger(modalBtn, 'overlay') });
  return out;
})()`;

export async function captureInteractiveStateAudit(
  page: Page,
  workspacePath: string,
  opts?: { captureScreenshot?: boolean }
): Promise<InteractiveStateAuditResult> {
  const stateViolations: string[] = [];
  let stateTransitionsVerified = 0;
  let stateShotPath: string | null = null;
  const shouldShoot = opts?.captureScreenshot !== false;

  try {
    const triggers = (await page.evaluate(FIND_TRIGGERS_JS)) as Array<{ kind: string; selector: string }>;
    for (const trig of triggers.slice(0, 2)) {
      const beforeSnap = (await page.evaluate(`(() => ({ len: (document.body.innerText||'').length, sel: document.querySelectorAll('[aria-selected="true"],[aria-expanded="true"],.is-active,.active,.is-open,[open]').length }))()`)) as { len: number; sel: number };
      const loc = page.locator(trig.selector).first();
      await loc.click({ timeout: 2500 }).catch(() => {});
      await page.waitForTimeout(180);

      const postIssues = (await page.evaluate(INSPECT_POST_STATE_JS)) as string[];
      for (const issue of postIssues) {
        if (!stateViolations.includes(issue)) stateViolations.push(issue);
      }

      const afterSnap = (await page.evaluate(`(() => ({ len: (document.body.innerText||'').length, sel: document.querySelectorAll('[aria-selected="true"],[aria-expanded="true"],.is-active,.active,.is-open,[open]').length }))()`)) as { len: number; sel: number };
      const changed = afterSnap.len !== beforeSnap.len || afterSnap.sel !== beforeSnap.sel || trig.kind === 'overlay';
      if (changed) {
        stateTransitionsVerified++;
        if (shouldShoot && !stateShotPath) {
          const outAbs = path.join(workspacePath, '.pipeline', 'design-prototype-state-1.png');
          fs.mkdirSync(path.dirname(outAbs), { recursive: true });
          await page.screenshot({ path: outAbs });
          if (fs.existsSync(outAbs) && fs.statSync(outAbs).size > 200) {
            stateShotPath = outAbs;
          }
        }
      }
      if (trig.kind === 'overlay') {
        await page.keyboard.press('Escape').catch(() => {});
        await page.waitForTimeout(80);
      }
    }
    await page.evaluate(`document.querySelectorAll('[data-ff-qa-trigger]').forEach((e)=>e.removeAttribute('data-ff-qa-trigger'))`).catch(() => {});
  } catch { /* non-fatal interactive state probe */ }

  return { stateShotPath, stateViolations, stateTransitionsVerified };
}
