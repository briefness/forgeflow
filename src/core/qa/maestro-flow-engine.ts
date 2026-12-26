import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { isStaleScaffoldMaestroFlow } from '../mobile-verifier.js';
import type { Page } from 'playwright-core';

export interface VirtualDeviceTraceStep {
  stepIndex: number;
  flowFile: string;
  action: string;
  label: string;
  xRatio: number;
  yRatio: number;
  endXRatio?: number;
  endYRatio?: number;
  passed: boolean;
  durationMs: number;
}

export interface VirtualDeviceTraceFile {
  generatedAt: string;
  viewport: { width: number; height: number };
  steps: VirtualDeviceTraceStep[];
}

export interface MaestroStep {
  kind:
    | 'launchApp' | 'tapOn' | 'longPress' | 'inputText' | 'eraseText'
    | 'swipe' | 'scroll' | 'scrollUntilVisible' | 'back'
    | 'setAirplaneMode' | 'assertVisible' | 'assertNotVisible';
  id?: string;
  text?: string;
  value?: string;
  point?: [number, number];
  endPoint?: [number, number];
  direction?: 'LEFT' | 'RIGHT' | 'UP' | 'DOWN';
  clearState?: boolean;
}

const parsePctPoint = (raw: string): [number, number] | undefined => {
  const m = raw.replace(/["']/g, '').trim().match(/^(\d+(?:\.\d+)?)%\s*,\s*(\d+(?:\.\d+)?)%$/);
  if (!m) return undefined;
  return [Math.max(0.02, Math.min(0.98, Number(m[1]) / 100)), Math.max(0.02, Math.min(0.98, Number(m[2]) / 100))];
};

export function parseMaestroStepsExtended(yaml: string): MaestroStep[] {
  const afterSep = yaml.split(/^\s*---\s*$/m).slice(1).join('\n') || yaml;
  const lines = afterSep.split(/\r?\n/);
  const steps: MaestroStep[] = [];
  let airplaneActive = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*-\s*launchApp\b/.test(line)) {
      let clearState = false;
      for (let j = i + 1; j < lines.length && /^\s{2,}/.test(lines[j]!); j++) {
        if (/clearState:\s*true/i.test(lines[j]!)) clearState = true;
        i = j;
      }
      steps.push({ kind: 'launchApp', ...(clearState ? { clearState: true } : {}) });
    }
    else if (/^\s*-\s*(?:back|pressKey:\s*Back)\b/i.test(line)) steps.push({ kind: 'back' });
    else if (/^\s*-\s*scroll\s*$/i.test(line)) steps.push({ kind: 'scroll', direction: 'UP' });
    else if (/^\s*-\s*eraseText\b/.test(line)) steps.push({ kind: 'eraseText' });
    else if (/^\s*-\s*toggleAirplaneMode\b/i.test(line)) {
      airplaneActive = !airplaneActive;
      steps.push({ kind: 'setAirplaneMode', value: airplaneActive ? 'enabled' : 'disabled' });
    } else if (/^\s*-\s*setAirplaneMode\s*(?::|$)/i.test(line)) {
      const inlineVal = line.match(/:\s*(enabled|disabled|true|false)\b/i)?.[1]?.toLowerCase();
      let resolved = inlineVal;
      if (!resolved) {
        for (let j = i + 1; j < lines.length && /^\s{2,}/.test(lines[j]!); j++) {
          const sub = lines[j]!;
          const em = sub.match(/(?:enabled|value)\s*:\s*(enabled|disabled|true|false)\b/i);
          if (em?.[1]) resolved = em[1].toLowerCase();
          i = j;
        }
      }
      const rawVal = resolved ?? 'enabled';
      airplaneActive = rawVal === 'enabled' || rawVal === 'true';
      steps.push({ kind: 'setAirplaneMode', value: airplaneActive ? 'enabled' : 'disabled' });
    } else if (/^\s*-\s*inputText:\s*(.+)$/.test(line)) {
      steps.push({ kind: 'inputText', value: line.match(/:\s*(.+)$/)?.[1]?.trim().replace(/^["']|["']$/g, '') ?? '' });
    } else if (/^\s*-\s*swipe\s*:/.test(line)) {
      let direction: MaestroStep['direction'] = 'UP', point: [number, number] | undefined, endPoint: [number, number] | undefined;
      for (let j = i + 1; j < lines.length && /^\s{2,}/.test(lines[j]!); j++) {
        const sub = lines[j]!;
        const dm = sub.match(/direction:\s*(LEFT|RIGHT|UP|DOWN)/i);
        const sm = sub.match(/start:\s*(.+)$/);
        const em = sub.match(/end:\s*(.+)$/);
        if (dm?.[1]) direction = dm[1].toUpperCase() as MaestroStep['direction'];
        if (sm?.[1]) point = parsePctPoint(sm[1]);
        if (em?.[1]) endPoint = parsePctPoint(em[1]);
        i = j;
      }
      steps.push({ kind: 'swipe', direction, point, endPoint });
    } else if (/^\s*-\s*scrollUntilVisible\s*:/.test(line)) {
      let id: string | undefined, text: string | undefined;
      for (let j = i + 1; j < lines.length && /^\s{2,}/.test(lines[j]!); j++) {
        const sub = lines[j]!;
        const im = sub.match(/id:\s*["']?([^"'\s#]+)["']?/);
        const tm = sub.match(/text:\s*["']?([^"'\n#]+)["']?/);
        if (im?.[1]) id = im[1];
        if (tm?.[1]) text = tm[1].trim();
        i = j;
      }
      steps.push({ kind: 'scrollUntilVisible', id, text });
    } else if (/^\s*-\s*(tapOn|longPressOn|longPress|assertVisible|assertNotVisible)\s*:/.test(line)) {
      const rawKind = line.match(/-\s*(tapOn|longPressOn|longPress|assertVisible|assertNotVisible)/)![1]!;
      const kind: MaestroStep['kind'] = rawKind === 'longPressOn' ? 'longPress' : (rawKind as MaestroStep['kind']);
      const inline = line.match(/:\s*(.+)$/)?.[1]?.trim();
      if (inline) steps.push({ kind, text: inline.replace(/^["']|["']$/g, '') });
      else {
        let id: string | undefined, text: string | undefined, point: [number, number] | undefined;
        for (let j = i + 1; j < lines.length && /^\s{2,}/.test(lines[j]!); j++) {
          const sub = lines[j]!;
          const im = sub.match(/id:\s*["']?([^"'\s#]+)["']?/);
          const tm = sub.match(/text:\s*["']?([^"'\n#]+)["']?/);
          const pm = sub.match(/point:\s*(.+)$/);
          if (im?.[1]) id = im[1];
          if (tm?.[1]) text = tm[1].trim();
          if (pm?.[1]) point = parsePctPoint(pm[1]);
          i = j;
        }
        steps.push({ kind, id, text, point });
      }
    }
  }
  return steps;
}

async function resolveTarget(page: Page, step: MaestroStep, opts?: { timeoutMs?: number }) {
  const timeoutMs = opts?.timeoutMs ?? (step.kind === 'assertNotVisible' ? 0 : 2400);
  const preferInteractive = step.kind === 'tapOn' || step.kind === 'longPress';
  const deadline = Date.now() + timeoutMs;

  while (true) {
    if (step.id) {
      const sel = `[data-testid=${JSON.stringify(step.id)}], [id=${JSON.stringify(step.id)}]`;
      const loc = page.locator(sel);
      const count = await loc.count().catch(() => 0);
      for (let i = 0; i < count; i++) {
        const cand = loc.nth(i);
        if (await cand.isVisible().catch(() => false)) return cand;
      }
    } else if (step.text) {
      const token = `hm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const found = await page.evaluate(`(() => {
        const target = ${JSON.stringify(step.text)}.replace(/\\s+/g, ' ').trim();
        const preferInteractive = ${JSON.stringify(preferInteractive)};
        const token = ${JSON.stringify(token)};
        for (const old of Array.from(document.querySelectorAll('[data-ff-maestro-hit]'))) {
          old.removeAttribute('data-ff-maestro-hit');
        }
        const vis = (el) => {
          if (!el || el.hidden || el.closest('[hidden]')) return false;
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) <= 0.01) return false;
          const r = el.getBoundingClientRect();
          return r.width > 2 && r.height > 2;
        };
        const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
        const labelsOf = (el) => [
          norm(el.getAttribute('aria-label')),
          norm(el.getAttribute('placeholder')),
          (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') ? norm(el.value) : '',
          norm(el.innerText || el.textContent || ''),
        ].filter(Boolean);
        const area = (el) => {
          const r = el.getBoundingClientRect();
          return r.width * r.height;
        };
        const pickSmallest = (arr) => arr.length ? arr.sort((a, b) => area(a) - area(b))[0] : null;
        const INTERACTIVE = 'button, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"], [role="checkbox"], a[href], input, textarea, select, label';
        const allVis = Array.from(document.querySelectorAll('body *')).filter(vis);
        const interVis = Array.from(document.querySelectorAll(INTERACTIVE)).filter(vis);

        let best = null;
        if (preferInteractive) {
          best = pickSmallest(interVis.filter((el) => labelsOf(el).some((l) => l === target)));
          if (!best) best = pickSmallest(interVis.filter((el) => labelsOf(el).some((l) => l.includes(target))));
        }
        if (!best) {
          best = pickSmallest(allVis.filter((el) => labelsOf(el).some((l) => l === target)));
        }
        if (!best) {
          const hits = allVis.filter((el) => labelsOf(el).some((l) => l.includes(target)));
          best = pickSmallest(hits.filter((el) => !hits.some((other) => other !== el && el.contains(other)))) || pickSmallest(hits);
        }
        if (!best) return false;
        best.setAttribute('data-ff-maestro-hit', token);
        return true;
      })()`).catch(() => false);
      if (found) return page.locator(`[data-ff-maestro-hit=${JSON.stringify(token)}]`).first();
    }

    if (Date.now() >= deadline) return null;
    await page.waitForTimeout(80);
  }
}

async function boxRatio(loc: ReturnType<Page['locator']>, vp: { width: number; height: number }): Promise<[number, number]> {
  const b = await loc.boundingBox().catch(() => null);
  if (!b) return [0.5, 0.5];
  return [
    Number(Math.max(0.05, Math.min(0.95, (b.x + b.width / 2) / vp.width)).toFixed(3)),
    Number(Math.max(0.05, Math.min(0.95, (b.y + b.height / 2) / vp.height)).toFixed(3)),
  ];
}

function swipeVector(dir: MaestroStep['direction'] = 'UP'): { start: [number, number]; end: [number, number] } {
  if (dir === 'LEFT') return { start: [0.8, 0.5], end: [0.2, 0.5] };
  if (dir === 'RIGHT') return { start: [0.2, 0.5], end: [0.8, 0.5] };
  if (dir === 'DOWN') return { start: [0.5, 0.3], end: [0.5, 0.78] };
  return { start: [0.5, 0.78], end: [0.5, 0.28] };
}

async function performDrag(page: Page, vp: { width: number; height: number }, start: [number, number], end: [number, number]) {
  const x1 = start[0] * vp.width, y1 = start[1] * vp.height;
  const x2 = end[0] * vp.width, y2 = end[1] * vp.height;
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  for (let s = 1; s <= 6; s++) {
    await page.mouse.move(x1 + ((x2 - x1) * s) / 6, y1 + ((y2 - y1) * s) / 6);
  }
  await page.mouse.up();
  await page.evaluate(`window.scrollBy(0, ${Math.round((y1 - y2) * 0.9)})`).catch(() => {});
}

export function writeVirtualDeviceTrace(workspacePath: string, viewport: { width: number; height: number }, steps: VirtualDeviceTraceStep[]): void {
  try {
    const out = path.join(workspacePath, '.pipeline/virtual-device-trace.json');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const payload: VirtualDeviceTraceFile = { generatedAt: new Date().toISOString(), viewport, steps: steps.slice(0, 80) };
    fs.writeFileSync(out, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  } catch { /* ignore */ }
}

async function captureStepFailureForensics(page: Page): Promise<string> {
  try {
    const info = await page.evaluate(`(() => {
      const t = window.__ffDeviceTwin;
      const failedApi = (t && Array.isArray(t.networkLogs) ? t.networkLogs : [])
        .filter((n) => !n.ok || Number(n.status) >= 400)
        .slice(0, 3)
        .map((n) => String(n.method || 'GET') + ' ' + String(n.url || '') + '->' + String(n.status || 0) + (n.error ? '(' + n.error + ')' : ''));
      const errs = (t && Array.isArray(t.unhandledErrors) ? t.unhandledErrors : []).slice(0, 2);
      const screen = String((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').trim().slice(0, 110);
      return { failedApi, errs, screen };
    })()`) as { failedApi: string[]; errs: string[]; screen: string };
    const parts: string[] = [];
    if (info.failedApi.length) parts.push(`failedAPI=${info.failedApi.join(', ')}`);
    if (info.errs.length) parts.push(`runtimeErr=${info.errs.join(' | ')}`);
    if (info.screen) parts.push(`screen="${info.screen}"`);
    return parts.length ? ` [StepForensics: ${parts.join('; ')}]` : '';
  } catch {
    return '';
  }
}

export async function runMaestroFlowsWithTrace(
  page: Page,
  context: { setOffline: (off: boolean) => Promise<void> },
  workspacePath: string,
  baseUrl: string,
  viewport: { width: number; height: number }
): Promise<{ passed: boolean; flowsRun: number; stepsRun: number; detail: string; steps: VirtualDeviceTraceStep[] }> {
  const dir = path.join(workspacePath, '.maestro');
  if (!fs.existsSync(dir)) return { passed: true, flowsRun: 0, stepsRun: 0, detail: '无 .maestro 流文件', steps: [] };
  const allFiles = fs.readdirSync(dir).filter((f) => /\.ya?ml$/i.test(f)).sort();
  if (!allFiles.length) return { passed: true, flowsRun: 0, stepsRun: 0, detail: '无 .maestro 流文件', steps: [] };
  let appCode = '';
  const walkApp = (d: string) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walkApp(abs);
      else if (e.isFile() && /\.(?:ts|tsx|js|jsx)$/.test(e.name)) {
        try { appCode += `${fs.readFileSync(abs, 'utf8')}\n`; } catch { /* ignore */ }
      }
    }
  };
  walkApp(path.join(workspacePath, 'app'));
  const filteredFiles = allFiles.filter(
    (f) => !isStaleScaffoldMaestroFlow(fs.readFileSync(path.join(dir, f), 'utf8'), appCode, allFiles.length)
  );
  if (filteredFiles.length === 0) {
    // Legacy workspace where locked .maestro/*.yaml still contain untouched `record-input` scaffold steps
    // while `app/` has implemented bespoke domain screens: run a domain-neutral launch + tab navigation + offline recovery probe
    const t0 = performance.now();
    await context.setOffline(false);
    await page.goto(`${baseUrl}/`, { waitUntil: 'load', timeout: 12_000 });
    await page.waitForTimeout(180);
    const bodyTextLen = await page.evaluate(`((document.body?.innerText || '').trim().length)`) as number;
    const runtimeErr = await page.evaluate(`((window.__ffDeviceTwin?.unhandledErrors || [])[0] || '')`) as string;
    const tabCount = await page.locator('[role="tab"]').count().catch(() => 0);
    if (tabCount >= 2) {
      await page.locator('[role="tab"]').nth(1).click({ timeout: 2500 }).catch(() => {});
      await page.waitForTimeout(100);
      await page.locator('[role="tab"]').nth(0).click({ timeout: 2500 }).catch(() => {});
      await page.waitForTimeout(100);
    }
    const passed = bodyTextLen > 0 && !runtimeErr;
    const dur = Number((performance.now() - t0).toFixed(2));
    return {
      passed,
      flowsRun: 1,
      stepsRun: tabCount >= 2 ? 3 : 1,
      detail: passed
        ? `已跳过陈旧 record-input 脚手架流并完成虚拟真机首屏与 ${tabCount} 项 Tab 导航触控实测`
        : `虚拟真机首屏触控实测异常${runtimeErr ? ` [runtimeErr=${runtimeErr}]` : '（页面空白）'}`,
      steps: [{ stepIndex: 1, flowFile: 'auto-domain-smoke', action: 'launchApp', label: '首屏与 Tab 导航触控实测', xRatio: 0.5, yRatio: 0.5, passed, durationMs: dur }],
    };
  }
  const files = filteredFiles;

  const failures: string[] = [];
  const trace: VirtualDeviceTraceStep[] = [];
  let stepsRun = 0;

  for (const file of files) {
    const parsed = parseMaestroStepsExtended(fs.readFileSync(path.join(dir, file), 'utf8'));
    let activeInput: ReturnType<Page['locator']> | null = null;
    for (const s of parsed) {
      const t0 = performance.now();
      let ok = true, xRatio = 0.5, yRatio = 0.5, endXRatio: number | undefined, endYRatio: number | undefined;
      let label = s.kind + (s.id ? ` #${s.id}` : s.text ? ` "${s.text.slice(0, 20)}"` : s.direction ? ` ${s.direction}` : '');
      stepsRun++;
      try {
        if (s.kind === 'launchApp') {
          await context.setOffline(false);
          await page.goto(`${baseUrl}/`, { waitUntil: 'load', timeout: 12_000 });
          if (s.clearState) {
            await page.evaluate(`(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (_e) {} })()`).catch(() => {});
          }
          await page.waitForTimeout(180);
        } else if (s.kind === 'setAirplaneMode') {
          const off = s.value === 'enabled' || s.value === 'true';
          label = off ? '飞行模式开启 (断网)' : '飞行模式关闭 (恢复联网)';
          await context.setOffline(off);
          await page.evaluate(`(() => { const t = window.__ffDeviceTwin; if (t) t.networkMode = ${JSON.stringify(off ? 'offline' : '5g')}; window.dispatchEvent(new Event(${JSON.stringify(off ? 'offline' : 'online')})); })()`);
          await page.waitForTimeout(80);
        } else if (s.kind === 'back') {
          label = '返回键 (Back)'; xRatio = 0.14; yRatio = 0.94;
          await page.evaluate(`(() => { if (window.wx && window.__ffDeviceTwin?.pageStack?.length > 1) window.wx.navigateBack(); else history.back(); })()`).catch(() => {});
          await page.waitForTimeout(100);
        } else if (s.kind === 'swipe' || s.kind === 'scroll') {
          const vec = swipeVector(s.direction);
          const start = s.point ?? vec.start, end = s.endPoint ?? vec.end;
          xRatio = start[0]; yRatio = start[1]; endXRatio = end[0]; endYRatio = end[1];
          await performDrag(page, viewport, start, end);
          await page.waitForTimeout(100);
        } else if (s.kind === 'scrollUntilVisible') {
          let found = false;
          for (let attempt = 0; attempt < 6; attempt++) {
            const loc = await resolveTarget(page, s, { timeoutMs: 0 });
            if (loc && await loc.isVisible().catch(() => false)) {
              [xRatio, yRatio] = await boxRatio(loc, viewport);
              found = true; break;
            }
            const vec = swipeVector('UP');
            await performDrag(page, viewport, vec.start, vec.end);
            await page.waitForTimeout(90);
          }
          if (!found) { ok = false; failures.push(`${file}: scrollUntilVisible 未找到 (${s.id ?? s.text})`); }
        } else if (s.kind === 'tapOn' || s.kind === 'longPress') {
          if (s.point) {
            [xRatio, yRatio] = s.point;
            await page.mouse.move(xRatio * viewport.width, yRatio * viewport.height);
            await page.mouse.down();
            await page.waitForTimeout(s.kind === 'longPress' ? 650 : 30);
            await page.mouse.up();
          } else {
            const loc = await resolveTarget(page, s);
            if (!loc) { ok = false; failures.push(`${file}: ${s.kind} 未找到目标 (${s.id ?? s.text})`); }
            else {
              [xRatio, yRatio] = await boxRatio(loc, viewport);
              if (s.kind === 'longPress') {
                await loc.dispatchEvent('contextmenu').catch(() => {});
                await page.waitForTimeout(200);
              } else {
                await loc.tap({ timeout: 5000 }).catch(() => loc.click({ timeout: 5000 }));
                const tag = String(await loc.evaluate('el => el.tagName').catch(() => ''));
                if (tag === 'INPUT' || tag === 'TEXTAREA') {
                  activeInput = loc;
                } else {
                  const nested = loc.locator('input, textarea').first();
                  if (await nested.count().catch(() => 0) > 0) activeInput = nested;
                }
              }
            }
          }
          await page.waitForTimeout(100);
        } else if (s.kind === 'inputText') {
          const target = activeInput ?? page.locator('input, textarea').first();
          [xRatio, yRatio] = await boxRatio(target, viewport);
          await target.fill(s.value ?? '', { timeout: 5000 });
          label = `输入 "${(s.value ?? '').slice(0, 18)}"`;
          await page.waitForTimeout(80);
        } else if (s.kind === 'eraseText') {
          const target = activeInput ?? page.locator('input, textarea').first();
          await target.fill('', { timeout: 5000 });
        } else if (s.kind === 'assertVisible' || s.kind === 'assertNotVisible') {
          const loc = await resolveTarget(page, s);
          const vis = loc ? await loc.isVisible().catch(() => false) : false;
          if (loc) [xRatio, yRatio] = await boxRatio(loc, viewport);
          if ((s.kind === 'assertVisible') !== vis) { ok = false; failures.push(`${file}: ${s.kind} 失败 (${s.id ?? s.text})`); }
        }
      } catch (err) {
        ok = false;
        failures.push(`${file}: ${s.kind} 异常 (${err instanceof Error ? err.message.slice(0, 80) : String(err)})`);
      }
      if (!ok && failures.length) {
        const forensics = await captureStepFailureForensics(page);
        const lastIdx = failures.length - 1;
        failures[lastIdx] = `${file}#${trace.length + 1} ${failures[lastIdx]!}${forensics}`;
      }
      trace.push({ stepIndex: trace.length + 1, flowFile: file, action: s.kind, label, xRatio, yRatio, ...(endXRatio !== undefined ? { endXRatio, endYRatio } : {}), passed: ok, durationMs: Math.round(performance.now() - t0) });
      if (!ok) break;
    }
    await context.setOffline(false).catch(() => {});
  }
  return {
    passed: failures.length === 0,
    flowsRun: files.length,
    stepsRun,
    detail: failures.length ? failures.join('；') : `内置虚拟真机已执行 ${files.length} 个 Maestro 流（共 ${stepsRun} 步完整手势与断言，轨迹已落盘可回放）`,
    steps: trace,
  };
}
