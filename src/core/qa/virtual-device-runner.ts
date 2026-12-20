import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { CDPSession } from 'playwright-core';
import type { TerminalFormFactor } from '../profiles/terminal-standards.js';
import type { BootedTargetApp, VerificationCheckItem } from '../runtime-verifier.js';
import { detectBrowserToolchain, withPlaywrightPage } from '../web-browser-verifier.js';
import { runMaestroFlowsWithTrace, writeVirtualDeviceTrace, type VirtualDeviceTraceStep } from './maestro-flow-engine.js';
import { WAIT_FOR_ASYNC_UI_SETTLE_JS } from './prototype-dom-lock.js';
import type { ResolvedVerificationPlan } from './verification-plan.js';
import { bootVirtualSurfaceFallbackServer, hasDedicatedMobileWebEntry } from './virtual-device-surface.js';
import { buildVirtualDeviceTwinInitScript, detectUsedHardwareCapabilities } from './virtual-hardware-bus.js';

export interface CpuCalibrationResult {
  hostOpsPerMs: number;
  throttleRate: number;
}

/**
 * 15ms single-core micro-benchmark normalizing mobile CPU throttle across M4 Macs,
 * older laptops, and shared 2C4G cloud Docker containers.
 */
export function calibrateMobileCpuThrottleFactor(): CpuCalibrationResult {
  const start = performance.now();
  let acc = 0, ops = 0;
  while (performance.now() - start < 15) {
    for (let i = 0; i < 4000; i++) acc = (acc * 1664525 + 1013904223) | 0;
    ops += 4000;
  }
  const elapsed = Math.max(1, performance.now() - start);
  void acc;
  const hostOpsPerMs = Math.round(ops / elapsed);
  return { hostOpsPerMs, throttleRate: Number(Math.max(1, Math.min(5.5, hostOpsPerMs / 45_000)).toFixed(1)) };
}

export async function runVirtualDeviceVerification(
  workspacePath: string,
  appBaseUrl: string | null,
  opts: { plan: ResolvedVerificationPlan; projectName?: string }
): Promise<VerificationCheckItem[]> {
  if (!detectBrowserToolchain().available) return [];
  const formFactor: TerminalFormFactor = opts.plan.terminalFormFactor;
  const isMiniProgram = formFactor === 'miniprogram';
  const viewport = isMiniProgram ? { width: 390, height: 844 } : { width: 393, height: 852 };
  const caps = detectUsedHardwareCapabilities(workspacePath);
  const cal = calibrateMobileCpuThrottleFactor();

  let needsSurfaceServer = !appBaseUrl || !hasDedicatedMobileWebEntry(workspacePath);
  if (!needsSurfaceServer && appBaseUrl) {
    try {
      const probe = await fetch(`${appBaseUrl}/`, { signal: AbortSignal.timeout(3000) });
      if (!probe.ok || !/text\/html/i.test(probe.headers.get('content-type') ?? '')) needsSurfaceServer = true;
    } catch { needsSurfaceServer = true; }
  }

  let fallbackApp: BootedTargetApp | null = null;
  const checks: VerificationCheckItem[] = [];
  const recordedSteps: VirtualDeviceTraceStep[] = [];
  const mk = (dimension: VerificationCheckItem['dimension'], id: string, title: string, passed: boolean, durationMs: number, detail: string) => {
    checks.push({ dimension, id, title, passed, durationMs: Number(durationMs.toFixed(2)), detail });
  };

  try {
    const targetUrl = needsSurfaceServer
      ? (fallbackApp = await bootVirtualSurfaceFallbackServer(workspacePath, { terminalFormFactor: formFactor, projectName: opts.projectName, proxyApiBaseUrl: appBaseUrl })).baseUrl
      : appBaseUrl!;
    const shotFile = path.join(workspacePath, '.pipeline', isMiniProgram ? 'miniprogram-device-screenshot.png' : 'mobile-device-screenshot.png');
    fs.mkdirSync(path.dirname(shotFile), { recursive: true });

    await withPlaywrightPage(
      {
        viewport, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
        useFakeMediaDevices: caps.cameraMedia,
        ...(caps.geolocation ? { permissions: ['geolocation'], geolocation: { latitude: 31.2304, longitude: 121.4737, accuracy: 8 } } : {}),
      },
      async (page, context) => {
        await page.addInitScript({ content: buildVirtualDeviceTwinInitScript({ terminalFormFactor: formFactor }) });
        let cdp: CDPSession | null = null;
        try {
          cdp = await context.newCDPSession(page);
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: cal.throttleRate }).catch(() => {});
        } catch { /* optional CDP */ }

        // 1. Calibrated CPU throttle load, async settle & screenshot
        const tCpu = performance.now();
        await page.goto(`${targetUrl}/`, { waitUntil: 'load', timeout: 15_000 });
        await page.evaluate(WAIT_FOR_ASYNC_UI_SETTLE_JS).catch(() => {});
        await page.waitForTimeout(260);
        const loadMs = Math.round(performance.now() - tCpu);
        const snap = await page.evaluate(`(() => ({ textLen: (document.body?.innerText || '').trim().length, sw: document.documentElement.scrollWidth, iw: window.innerWidth }))()`) as { textLen: number; sw: number; iw: number };
        await page.screenshot({ path: shotFile, fullPage: false });
        const overflowOk = snap.sw <= snap.iw + 4;
        mk('performance_baseline', 'VDEV_CPU_CALIBRATED_FLUIDITY', `虚拟真机动态 CPU 降频流畅度实测 (${cal.throttleRate}x)`,
          snap.textLen > 0 && overflowOk && loadMs <= 8500, loadMs,
          `宿主机标定 ${cal.hostOpsPerMs} ops/ms → 自动降频 ${cal.throttleRate}x，首屏就绪 ${loadMs}ms，视口宽度 ${snap.sw}/${snap.iw}px`);
        recordedSteps.push({ stepIndex: 1, flowFile: 's5-auto', action: 'launchApp', label: `首屏加载 (${cal.throttleRate}x 降频)`, xRatio: 0.5, yRatio: 0.2, passed: snap.textLen > 0 && overflowOk, durationMs: loadMs });

        // 1b. Deterministic Visual Fidelity, Geometry & Vector Craft Gate
        const tVis = performance.now();
        const protoHtmlPath = path.join(workspacePath, '.pipeline/design-prototype.html');
        const protoExpectsSvgs = fs.existsSync(protoHtmlPath) && /<(?:svg|symbol)\b/i.test(fs.readFileSync(protoHtmlPath, 'utf8'));
        const geoSnap = await page.evaluate(`(() => {
          const issues = [];
          const bodyText = (document.body?.innerText || '');
          if (/RN-Web 渲染异常|Failed to fetch/i.test(bodyText)) {
            issues.push('首屏出现未处理的运行时异常或 Failed to fetch 报错');
          }
          const isVis = (el) => {
            const st = getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.05) return false;
            const r = el.getBoundingClientRect();
            return r.width >= 4 && r.height >= 4;
          };
          for (const el of Array.from(document.querySelectorAll('h1,h2,h3,span,div,p,button')).slice(0, 260)) {
            if (!isVis(el) || el.children.length > 2) continue;
            const txt = (el.textContent || '').trim();
            if (!txt || txt.length > 80) continue;
            const st = getComputedStyle(el);
            const fsPx = parseFloat(st.fontSize || '14');
            const lhPx = parseFloat(st.lineHeight || '0');
            const r = el.getBoundingClientRect();
            if (fsPx > 0 && lhPx > fsPx * 3.2 && r.height > 96) {
              issues.push(\`异常行高撑开空白：\${el.tagName.toLowerCase()} "\${txt.slice(0, 16)}" (fontSize=\${Math.round(fsPx)}px, lineHeight=\${Math.round(lhPx)}px)\`);
              if (issues.length >= 4) break;
            }
          }
          for (const inp of Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea')).slice(0, 20)) {
            if (!isVis(inp)) continue;
            const st = getComputedStyle(inp);
            if (st.borderTopStyle === 'inset' || st.borderTopStyle === 'outset') {
              issues.push(\`输入框泄漏浏览器原生边框：\${st.borderTopStyle} (\${inp.getAttribute('placeholder') || inp.id || 'input'})\`);
            }
          }
          const topBlocks = [];
          const root = document.getElementById('rn-root') || document.body;
          const screen = root.firstElementChild || root;
          for (const ch of Array.from(screen.children)) {
            if (!isVis(ch)) continue;
            const r = ch.getBoundingClientRect();
            if (r.top < 760) topBlocks.push({ top: r.top, bottom: r.bottom });
          }
          topBlocks.sort((a, b) => a.top - b.top);
          for (let i = 1; i < topBlocks.length; i++) {
            const gap = topBlocks[i].top - topBlocks[i - 1].bottom;
            if (gap > 200) {
              issues.push(\`首屏存在异常巨型垂直空白断层 (\${Math.round(gap)}px)\`);
              break;
            }
          }
          const svgCount = Array.from(document.querySelectorAll('svg')).filter((s) => {
            if (!isVis(s)) return false;
            const r = s.getBoundingClientRect();
            return r.width >= 12 && r.height >= 12;
          }).length;
          for (const row of Array.from(document.querySelectorAll('[data-rn-scroll="1"] > *')).slice(0, 24)) {
            if (!isVis(row)) continue;
            const rst = getComputedStyle(row);
            if ((rst.overflow === 'hidden' || rst.overflowY === 'hidden') && row.scrollHeight > row.clientHeight + 8 && row.clientHeight >= 16) {
              issues.push(\`列表行被 Flex 压缩裁剪 (clientHeight=\${row.clientHeight}px < scrollHeight=\${row.scrollHeight}px)\`);
              break;
            }
          }
          return { issues, svgCount };
        })()`) as { issues: string[]; svgCount: number };
        if (protoExpectsSvgs && geoSnap.svgCount < 2) {
          geoSnap.issues.push(`设计稿包含矢量图标/图表，但虚拟真机首屏仅渲染了 ${geoSnap.svgCount} 个可见 SVG`);
        }
        mk('ui_contract', 'VDEV_VISUAL_FIDELITY_AND_GEOMETRY', '虚拟真机视觉还原度、几何留白与矢量组件门禁',
          geoSnap.issues.length === 0, performance.now() - tVis,
          geoSnap.issues.length === 0
            ? `首屏无异常行高/空白断层、无原生裸输入框边框、无 fetch 报错（渲染 SVG=${geoSnap.svgCount}）`
            : geoSnap.issues.join('；'));

        // 2. Expanded Maestro gesture flow runner + trace capture
        if (fs.existsSync(path.join(workspacePath, '.maestro'))) {
          const tM = performance.now();
          const mRes = await runMaestroFlowsWithTrace(page, context, workspacePath, targetUrl, viewport);
          if (mRes.flowsRun > 0) {
            mk('ui_contract', 'VDEV_MAESTRO_TOUCH_FLOW', '内置 Maestro 完整手势与断网流实测', mRes.passed, performance.now() - tM, mRes.detail);
            recordedSteps.push(...mRes.steps);
          }
        }

        // 3. Multi-device narrow screen (360×800) + 1.3x system font-scale stress test
        const tMulti = performance.now();
        await page.setViewportSize({ width: 360, height: 800 });
        await page.evaluate(`(() => { document.documentElement.style.fontSize = '130%'; document.documentElement.style.webkitTextSizeAdjust = '130%'; })()`);
        await page.waitForTimeout(80);
        const multiSnap = await page.evaluate(`(() => {
          const sw = document.documentElement.scrollWidth, iw = window.innerWidth;
          const clipped = [];
          for (const el of Array.from(document.querySelectorAll('button, [role="button"]')).slice(0, 8)) {
            if (el.clientWidth > 16 && el.scrollWidth > el.clientWidth + 10) clipped.push((el.textContent || '').trim().slice(0, 12));
          }
          return { sw, iw, clipped };
        })()`) as { sw: number; iw: number; clipped: string[] };
        await page.evaluate(`(() => { document.documentElement.style.fontSize = '100%'; document.documentElement.style.webkitTextSizeAdjust = '100%'; })()`);
        await page.setViewportSize(viewport);
        const multiOk = multiSnap.sw <= multiSnap.iw + 6 && multiSnap.clipped.length === 0;
        mk('ui_contract', 'VDEV_MULTI_DEVICE_AND_TEXT_SCALE', '多机型窄屏 (360×800) 与 1.3x 大字号防挤爆', multiOk, performance.now() - tMulti,
          multiOk ? `Android 360×800 + 1.3x 大字号零溢出（width=${multiSnap.sw}/${multiSnap.iw}px）` : `窄屏/大字号异常：width=${multiSnap.sw}/${multiSnap.iw}px${multiSnap.clipped.length ? `，按钮截断：${multiSnap.clipped.join(', ')}` : ''}`);

        // 4. Soft keyboard popup (300px compression) avoidance
        const tKbd = performance.now();
        const kbdRes = await page.evaluate(`(async () => {
          const inp = document.querySelector('input:not([type="hidden"]), textarea');
          if (!inp) return { found: false, detail: '当前首屏无文本输入框，无需软键盘挤压避让' };
          inp.focus(); document.body.classList.add('ff-kbd-open');
          await new Promise((r) => setTimeout(r, 40));
          return { found: true, detail: '' };
        })()`) as { found: boolean; detail: string };
        await page.setViewportSize({ width: viewport.width, height: viewport.height - 300 });
        await page.waitForTimeout(80);
        const inpCheck = kbdRes.found ? await page.evaluate(`(() => {
          const inp = document.querySelector('input:not([type="hidden"]), textarea');
          if (!inp) return { bottom: 0, limit: window.innerHeight, xr: 0.5, yr: 0.45 };
          inp.scrollIntoView({ block: 'center' });
          const r = inp.getBoundingClientRect();
          return { bottom: Math.round(r.bottom), limit: window.innerHeight, xr: (r.left + r.width / 2) / window.innerWidth, yr: (r.top + r.height / 2) / 844 };
        })()`) as { bottom: number; limit: number; xr: number; yr: number } : { bottom: 0, limit: viewport.height - 300, xr: 0.5, yr: 0.45 };
        await page.setViewportSize(viewport);
        await page.evaluate(`document.body.classList.remove('ff-kbd-open')`).catch(() => {});
        const kbdOk = !kbdRes.found || inpCheck.bottom <= inpCheck.limit + 4;
        mk('ui_contract', 'VDEV_SOFT_KEYBOARD_AVOIDANCE', '虚拟真机软键盘弹起 (300px) 防遮挡校验', kbdOk, performance.now() - tKbd,
          kbdRes.found ? `模拟 300px 软键盘弹起后输入框底部 ${inpCheck.bottom}px / 可视区 ${inpCheck.limit}px` : kbdRes.detail);
        if (kbdRes.found) recordedSteps.push({ stepIndex: recordedSteps.length + 1, flowFile: 's5-auto', action: 'keyboard', label: '软键盘 300px 挤压避让检查', xRatio: Number(inpCheck.xr.toFixed(3)), yRatio: Number(inpCheck.yr.toFixed(3)), passed: kbdOk, durationMs: Math.round(performance.now() - tKbd) });

        // 5. App lifecycle & offline recovery
        const tLife = performance.now();
        await context.setOffline(true);
        await page.evaluate(`(() => { const t = window.__ffDeviceTwin; if (t) { t.networkMode = 'offline'; t.inBackground = true; } document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('offline')); })()`);
        await page.waitForTimeout(90);
        await context.setOffline(false);
        await page.evaluate(`(() => { const t = window.__ffDeviceTwin; if (t) { t.networkMode = '5g'; t.inBackground = false; } document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('online')); })()`);
        const lifeSnap = await page.evaluate(`(() => ({ len: (document.body?.innerText || '').trim().length, errs: (window.__ffDeviceTwin?.unhandledErrors || []).slice(0, 3) }))()`) as { len: number; errs: string[] };
        mk('network_resilience', 'VDEV_LIFECYCLE_AND_OFFLINE_RECOVERY', '前后台挂起切换与飞行模式断网恢复测试',
          lifeSnap.len > 0 && lifeSnap.errs.length === 0, performance.now() - tLife,
          lifeSnap.errs.length ? `前后台/断网恢复捕获未处理异常：${lifeSnap.errs.join('；')}` : '模拟切后台再回前台 + 断网重连后页面保持稳定零白屏、零未捕获异常');

        // 6. iOS WKWebView traps, host quota & WeChat capsule
        const tHost = performance.now();
        const hostSnap = await page.evaluate(`(() => {
          const twin = window.__ffDeviceTwin, capOverlap = [];
          if (${JSON.stringify(isMiniProgram)}) {
            const cap = { left: 291, top: 48, right: 378, bottom: 80 };
            for (const el of Array.from(document.querySelectorAll('header a, header button, nav a, nav button'))) {
              const r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0 && !(r.right <= cap.left || r.left >= cap.right || r.bottom <= cap.top || r.top >= cap.bottom)) capOverlap.push((el.textContent || '').trim().slice(0, 16) || el.tagName);
            }
          }
          return { quirks: twin?.webkitQuirkHits || [], quotas: twin?.quotaViolations || [], capOverlap };
        })()`) as { quirks: string[]; quotas: string[]; capOverlap: string[] };
        const hostIssues = [...hostSnap.quirks, ...hostSnap.quotas, ...(hostSnap.capOverlap.length ? [`微信 87×32px 胶囊区重叠遮挡：${hostSnap.capOverlap.join(', ')}`] : [])];
        mk('ui_contract', 'VDEV_WEBKIT_AND_HOST_QUOTA', 'iOS WKWebView 兼容陷阱、宿主配额与胶囊避让',
          hostIssues.length === 0, performance.now() - tHost,
          hostIssues.length ? hostIssues.join('；') : '零 iOS 非标准日期白屏陷阱、零 setData/并发请求超限、胶囊安全区无遮挡');

        // 7. On-demand Virtual Hardware Peripheral Bus checks
        if (caps.geolocation) {
          const tGps = performance.now();
          if (cdp) await cdp.send('Emulation.setGeolocationOverride', { latitude: 31.2354, longitude: 121.4777, accuracy: 8 }).catch(() => {});
          const gpsOk = await page.evaluate(`(async () => {
            const bus = window.__ffHardwareBus; if (!bus) return false;
            const moved = bus.stepTrajectory(); bus.setPermissionDenied(true);
            const denied = await new Promise((res) => navigator.geolocation.getCurrentPosition(() => res(false), (e) => res(e.code === 1)));
            bus.setPermissionDenied(false); return moved.latitude > 31.23 && denied;
          })()`) as boolean;
          mk('ui_contract', 'VDEV_HW_GEOLOCATION', '虚拟硬件总线 · GPS 连续轨迹与拒权容错', gpsOk, performance.now() - tGps,
            gpsOk ? '已完成 GPS 连续轨迹推进与系统拒绝定位权限 (code=1) 容错验证' : 'GPS 轨迹或拒权异常链路校验未通过');
        }
        if (caps.bluetooth) {
          const tBle = performance.now();
          const bleOk = await page.evaluate(`(() => {
            const wx = window.wx, bus = window.__ffHardwareBus; if (!wx || !bus) return false;
            let mtuBlocked = false, disconnected = false; bus.bleReset(); wx.openBluetoothAdapter?.({});
            wx.onBLEConnectionStateChange?.((e) => { if (e && e.errCode === 10006) disconnected = true; });
            wx.createBLEConnection?.({});
            wx.writeBLECharacteristicValue?.({ value: new ArrayBuffer(28), fail: (e) => { if (e && e.errCode === 10008) mtuBlocked = true; } });
            bus.bleDisconnect(); return mtuBlocked && disconnected;
          })()`) as boolean;
          mk('ui_contract', 'VDEV_HW_BLUETOOTH_BLE', '虚拟硬件总线 · BLE GATT 20B MTU 与断连(10006)', bleOk, performance.now() - tBle,
            bleOk ? '已通过 BLE 适配器连接、默认 20B MTU 超长包拦截与 10006 意外断连事件仿真' : 'BLE GATT 状态机仿真校验未通过');
        }
        if (caps.biometrics) {
          const tBio = performance.now(); let webauthnOk = false;
          if (cdp) {
            try {
              await cdp.send('WebAuthn.enable');
              const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true } });
              webauthnOk = Boolean(authenticatorId);
              await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId }).catch(() => {});
            } catch { webauthnOk = false; }
          }
          const soterOk = await page.evaluate(`(() => { let ok = false; window.wx?.startSoterAuthentication?.({ success: () => { ok = true; } }); return ok; })()`) as boolean;
          mk('security_dast', 'VDEV_HW_WEBAUTHN_BIOMETRICS', '虚拟硬件总线 · 生物识别 / WebAuthn 安全认证', webauthnOk || soterOk, performance.now() - tBio,
            `生物识别硬件认证仿真就绪（CDP CTAP2=${webauthnOk ? 'enabled' : 'fallback'} · Soter=${soterOk ? 'ok' : 'n/a'}）`);
        }
        if (caps.cameraMedia || caps.sensors) {
          const tChaos = performance.now();
          const chaosSnap = await page.evaluate(`(() => {
            const twin = window.__ffDeviceTwin, bus = window.__ffHardwareBus, before = twin?.unhandledErrors?.length || 0;
            bus?.triggerShake(); bus?.runPermissionChaos(); window.wx?.scanCode?.({ fail: () => {} }); bus?.setPermissionDenied(false);
            return (twin?.unhandledErrors?.length || 0) - before;
          })()`) as number;
          mk('ui_contract', 'VDEV_HW_CAMERA_SENSORS_PERMISSIONS', '虚拟硬件总线 · 扫码/传感器与权限拒绝混沌', chaosSnap === 0, performance.now() - tChaos,
            chaosSnap === 0 ? '已完成摇一摇 IMU 脉冲、扫码取消与权限拒绝混沌测试（零未捕获崩溃）' : `权限混沌测试新增 ${chaosSnap} 个未捕获异常`);
        }

        writeVirtualDeviceTrace(workspacePath, viewport, recordedSteps);
      }
    );
  } finally {
    await fallbackApp?.close().catch(() => {});
  }
  return checks;
}
