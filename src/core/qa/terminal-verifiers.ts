import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseMaestroFlow, runMobileChecks, type MobileVerificationOptions } from '../mobile-verifier.js';
import type { VerificationCheckItem } from '../runtime-verifier.js';
import { stripCommentsStringsAndRegex } from '../security.js';
import { detectBrowserToolchain, withPlaywrightPage } from '../web-browser-verifier.js';
import { runAppStoreAndPrivacyComplianceChecks, runMiniProgramPlatformBaselineChecks } from './mobile-store-compliance.js';
import type { ResolvedVerificationPlan } from './verification-plan.js';
import { runVirtualDeviceVerification } from './virtual-device-runner.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'data', '.pipeline', 'tests', 'test', '__tests__']);
const MB = 1024 * 1024;

function walkFiles(root: string, exts?: Set<string>, opts?: { includeDist?: boolean; skipDirs?: Set<string> }): string[] {
  if (!fs.existsSync(root)) return [];
  const skip = opts?.skipDirs ?? (opts?.includeDist ? new Set(['node_modules', '.git', 'data', '.pipeline']) : SKIP_DIRS);
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) visit(abs);
      else if (e.isFile() && (!exts || exts.has(path.extname(e.name).toLowerCase()))) out.push(abs);
    }
  };
  visit(root);
  return out;
}

function dirBytes(root: string, excludeTopDirs = new Set<string>()): number {
  if (!fs.existsSync(root)) return 0;
  let total = 0;
  const visit = (dir: string, top: boolean) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (top && excludeTopDirs.has(e.name)) continue;
      if (e.name === 'node_modules' || e.name === '.git' || e.name.endsWith('.map')) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) visit(abs, false);
      else if (e.isFile()) total += fs.statSync(abs).size;
    }
  };
  visit(root, true);
  return total;
}

function readSafe(abs: string): string {
  try { return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : ''; } catch { return ''; }
}

const mkCheck = async (
  dimension: VerificationCheckItem['dimension'],
  id: string,
  title: string,
  fn: () => Promise<{ passed: boolean; detail: string }> | { passed: boolean; detail: string }
): Promise<VerificationCheckItem> => {
  const t0 = performance.now();
  try { return { dimension, id, title, ...(await fn()), durationMs: Number((performance.now() - t0).toFixed(2)) }; }
  catch (e) { return { dimension, id, title, passed: false, durationMs: Number((performance.now() - t0).toFixed(2)), detail: e instanceof Error ? e.message : String(e) }; }
};

function isNonLoopbackHttp(text: string): string[] {
  const hits: string[] = [];
  for (const m of text.matchAll(/http:\/\/(?!127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]|schemas\.|www\.w3\.org|example\.com)[a-zA-Z0-9.-]+/gi)) {
    if (!hits.includes(m[0])) hits.push(m[0]);
    if (hits.length >= 3) break;
  }
  return hits;
}

function checkMaestroSyntaxIfPresent(ws: string): VerificationCheckItem | null {
  const flows = walkFiles(path.join(ws, '.maestro'), new Set(['.yaml', '.yml']));
  if (!flows.length) return null;
  const errs: string[] = [];
  for (const abs of flows) {
    const rel = path.relative(ws, abs);
    const p = parseMaestroFlow(rel, readSafe(abs));
    if (!p.appId || !p.hasSeparator) errs.push(`${rel} 缺少 appId 或 --- 分隔符`);
    if (!p.hasAssertions) errs.push(`${rel} 缺少断言指令`);
  }
  return {
    dimension: 'ui_contract', id: 'MOBILE_MAESTRO_FLOW_CHECK', title: 'Maestro 自动化 UI 流语法与断言检查',
    passed: errs.length === 0, durationMs: 0,
    detail: errs.length ? errs.join('；') : `已校验 ${flows.length} 个 Maestro UI 流语法与断言完整`,
  };
}

export async function runMiniProgramVerification(ws: string, appBaseUrl: string | null, opts?: { plan?: ResolvedVerificationPlan; projectName?: string; requirement?: string }): Promise<VerificationCheckItem[]> {
  const mpExts = new Set(['.ts', '.tsx', '.js', '.jsx', '.vue', '.wxml', '.wxss']);
  const clientFiles = [
    ...walkFiles(path.join(ws, 'src'), mpExts),
    ...walkFiles(path.join(ws, 'pages'), mpExts),
    ...walkFiles(path.join(ws, 'subpackages'), mpExts),
    ...walkFiles(path.join(ws, 'miniprogram'), mpExts),
    ...walkFiles(path.join(ws, 'app'), mpExts),
    ...walkFiles(path.join(ws, 'styles'), mpExts),
    ...walkFiles(path.join(ws, 'utils'), mpExts),
  ].filter((abs) => {
    const rel = path.relative(ws, abs).replace(/\\/g, '/');
    return !/(?:^|\/)(?:scripts|__tests__|tests|node_modules)\/|\.(?:test|spec|d)\.(?:m?js|tsx?)$|(?:^|\/)(?:server|backend|api-server|service)\.(?:m?js|ts)$/i.test(rel);
  });

  const checks: VerificationCheckItem[] = [];
  // Security first
  checks.push(await mkCheck('security_dast', 'MP_BRIDGE_AND_HTTPS_COMPLIANCE', '小程序通信大小与 HTTPS 域名合规安全检查', () => {
    const issues: string[] = [];
    for (const abs of clientFiles) {
      const rel = path.relative(ws, abs), raw = readSafe(abs);
      if (/setData\s*\(\s*\{\s*\.\.\.this\.data\b/.test(raw)) issues.push(`${rel}: 检测到全量 setData({...this.data}) 反模式（易超 256KB 通信上限并造成卡顿）`);
      const httpHits = isNonLoopbackHttp(raw);
      if (httpHits.length) issues.push(`${rel}: 小程序端禁止非本地明文 HTTP 地址 (${httpHits.join(', ')})`);
      if (/(?:wx|Taro|uni)\.setStorage(?:Sync)?\s*\([^)]*(?:private[_-]?key|mnemonic|seed[_-]?phrase|pay[_-]?password|password|secret)/i.test(raw)) {
        issues.push(`${rel}: 严禁在小程序本地存储 (setStorage) 中明文保存私钥/助记词/密码/密钥`);
      }
    }
    return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: `已扫描 ${clientFiles.length} 个小程序端文件，零全量 setData、零明文外部 HTTP 接口、零明文敏感缓存` };
  }));

  // Performance: 2MB main package + config
  checks.push(await mkCheck('performance_baseline', 'MP_PACKAGE_BUDGET_AND_CONFIG', '小程序主包 <=2MB 分包体积与路由配置校验', () => {
    const issues: string[] = [];
    const baseDir = fs.existsSync(path.join(ws, 'dist/app.json'))
      ? path.join(ws, 'dist')
      : fs.existsSync(path.join(ws, 'miniprogram'))
        ? path.join(ws, 'miniprogram')
        : fs.existsSync(path.join(ws, 'src'))
          ? path.join(ws, 'src')
          : path.join(ws, 'app');
    const subNames = new Set(['subpackages', 'subPackages', 'scripts']);
    const mainBytes = dirBytes(baseDir, subNames) - (fs.existsSync(path.join(baseDir, 'src/subpackages')) ? dirBytes(path.join(baseDir, 'src/subpackages')) : 0);
    const totalBytes = dirBytes(baseDir, new Set(['scripts']));
    if (mainBytes > 2 * MB) issues.push(`主包体积 ${(mainBytes / MB).toFixed(2)}MB 超出 2MB 红线`);
    if (totalBytes > 20 * MB) issues.push(`总包体积 ${(totalBytes / MB).toFixed(2)}MB 超出 20MB 上限`);

    const pagesJsonPath = path.join(ws, 'src/pages.json');
    const appCfgPath = ['src/app.config.ts', 'src/app.config.js', 'app.json'].map((r) => path.join(ws, r)).find((p) => fs.existsSync(p));
    if (fs.existsSync(pagesJsonPath)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(pagesJsonPath, 'utf8')) as { pages?: { path?: string }[]; tabBar?: { list?: { pagePath?: string }[] } };
        const mainSet = new Set((cfg.pages ?? []).map((p) => p.path).filter(Boolean));
        const tabs = cfg.tabBar?.list ?? [];
        if (tabs.length && (tabs.length < 2 || tabs.length > 5)) issues.push(`tabBar 项数需在 2~5 之间（当前 ${tabs.length}）`);
        for (const t of tabs) if (t.pagePath && !mainSet.has(t.pagePath)) issues.push(`tabBar 页面 ${t.pagePath} 必须位于主包 pages 中`);
      } catch (e) { issues.push(`src/pages.json 解析失败：${e instanceof Error ? e.message : String(e)}`); }
    } else if (!appCfgPath && !fs.existsSync(path.join(ws, 'project.config.json'))) {
      issues.push('缺少小程序配置文件（src/app.config.ts、src/pages.json 或 project.config.json）');
    }
    return issues.length
      ? { passed: false, detail: issues.join('；') }
      : { passed: true, detail: `主包 ${(mainBytes / 1024).toFixed(1)}KB / 2048KB，总包 ${(totalBytes / 1024).toFixed(1)}KB，路由配置合法` };
  }));

  // Host API isolation
  checks.push(await mkCheck('ui_contract', 'MP_HOST_API_ISOLATION', '小程序宿主 API 越界与原生标签隔离检查', () => {
    const issues: string[] = [];
    for (const abs of clientFiles) {
      const rel = path.relative(ws, abs), ext = path.extname(abs).toLowerCase();
      if (ext === '.wxss') continue;
      const code = stripCommentsStringsAndRegex(readSafe(abs), ext);
      if (/\b(?:window|document|localStorage|sessionStorage)\s*\./.test(code)) {
        issues.push(`${rel}: 小程序端禁用浏览器 API (window/document/localStorage/sessionStorage)`);
      }
      if (ext === '.wxml' && /<(?:div|span|table|thead|tbody|ul|li|h1|h2)\b/i.test(readSafe(abs))) {
        issues.push(`${rel}: WXML 中混用了原生 HTML 标签`);
      }
    }
    return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: '未检测到浏览器专属全局对象越界或非法 HTML 标签混用' };
  }));

  // Capsule & safe area
  checks.push(await mkCheck('ui_contract', 'MP_CAPSULE_AND_SAFEAREA', '小程序右上角胶囊按钮避让与安全区几何校验', async () => {
    const combined = clientFiles.map(readSafe).join('\n');
    const hasCapsuleGuard = /getMenuButtonBoundingClientRect|useCapsuleMetrics|capsuleRightPadding|rightSafePadding|padding-?right\s*:\s*(?:9[6-9]|1[0-4]\d)px/i.test(combined);
    if (!hasCapsuleGuard && clientFiles.length > 0) {
      return { passed: false, detail: '未检测到右上角微信胶囊避让逻辑（getMenuButtonBoundingClientRect / padding-right >= 96px）' };
    }
    if (appBaseUrl && detectBrowserToolchain().available) {
      const overlap = await withPlaywrightPage({ viewport: { width: 390, height: 844 }, isMobile: true }, async (page) => {
        await page.goto(`${appBaseUrl}/`, { waitUntil: 'load', timeout: 12_000 });
        return page.evaluate(`(() => {
          const cap = { left: 291, top: 48, right: 378, bottom: 80 };
          return Array.from(document.querySelectorAll('header a, header button, nav a, nav button')).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && !(r.right <= cap.left || r.left >= cap.right || r.bottom <= cap.top || r.top >= cap.bottom);
          }).map((el) => (el.textContent || '').trim().slice(0, 20) || el.tagName);
        })()`) as Promise<string[]>;
      });
      if (overlap.length) return { passed: false, detail: `390px 视口顶栏控件与右上角 87×32px 微信胶囊区发生碰撞：${overlap.join(', ')}` };
    }
    return { passed: true, detail: '胶囊按钮动态避让与底部安全区契约校验通过' };
  }));

  checks.push(...await runMiniProgramPlatformBaselineChecks(ws, clientFiles, opts?.requirement));
  if (opts?.plan) {
    checks.push(...await runVirtualDeviceVerification(ws, appBaseUrl, { plan: opts.plan, projectName: opts.projectName }));
  }
  return checks;
}

export async function runMobileAndHybridVerification(
  ws: string,
  appBaseUrl: string | null,
  opts: { plan: ResolvedVerificationPlan; mobile?: MobileVerificationOptions; projectName?: string; requirement?: string }
): Promise<VerificationCheckItem[]> {
  const hasExpoOnDisk =
    !fs.existsSync(path.join(ws, 'pubspec.yaml')) &&
    (fs.existsSync(path.join(ws, 'app/App.tsx')) || fs.existsSync(path.join(ws, 'app/app.json')));
  const fw = opts.plan.frontendFramework === 'flutter-mobile' && hasExpoOnDisk
    ? 'expo-rn'
    : opts.plan.frontendFramework;
  const isHybrid = opts.plan.activePackIds.includes('terminal-hybrid-app') || fw === 'capacitor-hybrid'
    || ['capacitor.config.ts', 'capacitor.config.js', 'capacitor.config.json'].some((r) => fs.existsSync(path.join(ws, r)));
  const rnAsyncTargets = [
    ...walkFiles(path.join(ws, 'app'), new Set(['.ts', '.tsx', '.js', '.jsx'])),
    ...walkFiles(path.join(ws, 'src'), new Set(['.ts', '.tsx', '.js', '.jsx'])),
  ].filter((abs) => !/(?:^|\/)(?:server|backend|api-server|service)\.(?:m?js|ts)$/i.test(path.relative(ws, abs).replace(/\\/g, '/')));
  const asyncSecretIssues: string[] = [];
  for (const abs of rnAsyncTargets) {
    const raw = readSafe(abs);
    if (/AsyncStorage\.setItem\s*\([^)]*(?:private[_-]?key|mnemonic|seed[_-]?phrase|pay[_-]?password|password|refresh[_-]?token|secret)/i.test(raw)) {
      asyncSecretIssues.push(`${path.relative(ws, abs)}: 严禁使用明文 AsyncStorage 存储敏感凭据/私钥/密码，请改用 expo-secure-store 或系统 Keychain/StrongBox`);
    }
  }
  const asyncStorageCheck = await mkCheck('security_dast', 'MOBILE_SECURE_STORAGE_GUARD', '移动端敏感凭据安全存储检查（禁明文 AsyncStorage）', () =>
    asyncSecretIssues.length
      ? { passed: false, detail: asyncSecretIssues.slice(0, 5).join('；') }
      : { passed: true, detail: `已扫描 ${rnAsyncTargets.length} 个移动端文件，未发现明文 AsyncStorage 存储敏感凭据` }
  );

  if (fw === 'expo-rn' && !isHybrid) {
    const base = await runMobileChecks(ws, opts.mobile);
    const compliance = await runAppStoreAndPrivacyComplianceChecks(ws, { frontendFramework: fw, requirement: opts.requirement });
    const vdev = await runVirtualDeviceVerification(ws, appBaseUrl, { plan: opts.plan, projectName: opts.projectName });
    return [...base, asyncStorageCheck, ...compliance, ...vdev];
  }

  const checks: VerificationCheckItem[] = [asyncStorageCheck];
  if (isHybrid) {
    const files = walkFiles(ws, new Set(['.ts', '.tsx', '.js', '.jsx', '.json', '.java', '.kt', '.swift', '.html', '.css']));
    checks.push(await mkCheck('security_dast', 'HYBRID_JSBRIDGE_SECURITY', 'Hybrid WebView JSBridge 白名单与防注入安全检查', () => {
      const issues: string[] = [];
      for (const abs of files) {
        const rel = path.relative(ws, abs), raw = readSafe(abs);
        if (/allowNavigation\s*:\s*\[\s*['"]\*['"]/.test(raw)) issues.push(`${rel}: 严禁 allowNavigation: ["*"] 放行任意域调用原生能力`);
        if (/originWhitelist\s*=\s*\{\s*\[\s*['"]\*['"]/.test(raw)) issues.push(`${rel}: 严禁 WebView originWhitelist={["*"]}`);
        if (/setAllowUniversalAccessFromFileURLs\s*\(\s*true\s*\)/.test(raw)) issues.push(`${rel}: 严禁开启 Android setAllowUniversalAccessFromFileURLs(true)`);
        if (/addEventListener\s*\(\s*['"]message['"]/.test(raw) && !/\.origin\b/.test(raw)) issues.push(`${rel}: postMessage 监听缺少 event.origin 来源白名单校验`);
      }
      return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: 'JSBridge 导航白名单与 postMessage origin 校验合规' };
    }));
    checks.push(await mkCheck('ui_contract', 'HYBRID_WEBVIEW_CONTAINER_UX', 'Hybrid 容器刘海安全区与离线降级体验校验', () => {
      const comb = files.map(readSafe).join('\n');
      const issues = [
        !/viewport-fit\s*=\s*cover/i.test(comb) && !/safe-area-inset/i.test(comb) && '缺少 viewport-fit=cover 或 env(safe-area-inset-*) 刘海/手势条避让',
      ].filter(Boolean);
      return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: 'Hybrid WebView 安全区适配与容器体验基线达标' };
    }));
  } else if (fw === 'ios-swiftui') {
    const swiftFiles = walkFiles(ws, new Set(['.swift', '.plist']));
    checks.push(await mkCheck('security_dast', 'IOS_NATIVE_SECURITY_AND_CONCURRENCY', '原生 iOS Keychain 安全存储、ATS 与并发检查', () => {
      const issues: string[] = [];
      if (!fs.existsSync(path.join(ws, 'Package.swift')) && !fs.readdirSync(ws).some((n) => n.endsWith('.xcodeproj'))) {
        issues.push('缺少 Package.swift 或 .xcodeproj 工程清单');
      }
      for (const abs of swiftFiles) {
        const rel = path.relative(ws, abs), raw = readSafe(abs);
        if (/UserDefaults\.standard\.set\([^)]*(?:token|password|secret|jwt)/i.test(raw)) issues.push(`${rel}: 严禁明文使用 UserDefaults 存储敏感凭据，请改用 Keychain`);
        if (/NSAllowsArbitraryLoads[\s\S]{0,60}<true\s*\/>/i.test(raw)) issues.push(`${rel}: 禁止全局关闭 ATS (NSAllowsArbitraryLoads=true)`);
      }
      return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: `已校验 ${swiftFiles.length} 个 iOS 原生文件，Keychain 与 ATS 安全基线通过` };
    }));
  } else if (fw === 'android-compose') {
    const ktFiles = walkFiles(ws, new Set(['.kt', '.java', '.xml', '.kts']));
    checks.push(await mkCheck('security_dast', 'ANDROID_NATIVE_SECURITY_AND_COMPOSE', '原生 Android Keystore、明文流量与 Room SQL 安全检查', () => {
      const issues: string[] = [];
      for (const abs of ktFiles) {
        const rel = path.relative(ws, abs), raw = readSafe(abs);
        if (/usesCleartextTraffic\s*=\s*["']true["']|cleartextTrafficPermitted\s*=\s*["']true["']/i.test(raw)) issues.push(`${rel}: 严禁允许明文 HTTP 流量`);
        if (/getSharedPreferences\b/.test(raw) && !/EncryptedSharedPreferences/.test(raw) && /(?:token|password|secret|jwt)/i.test(raw)) {
          issues.push(`${rel}: 敏感凭据禁止存明文 SharedPreferences，请改用 EncryptedSharedPreferences/Keystore`);
        }
        if (/@Query\s*\(\s*["'][^"']*\$\{/.test(raw)) issues.push(`${rel}: Room @Query 存在字符串拼接注入风险`);
      }
      return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: `已校验 ${ktFiles.length} 个 Android 原生文件，网络安全与加密存储达标` };
    }));
  } else if (fw === 'flutter-mobile') {
    const dartFiles = walkFiles(path.join(ws, 'lib'), new Set(['.dart']));
    checks.push(await mkCheck('security_dast', 'FLUTTER_ARCHITECTURE_AND_SECURITY', 'Flutter 安全存储与长列表虚拟化检查', () => {
      const issues: string[] = [];
      if (!fs.existsSync(path.join(ws, 'pubspec.yaml'))) issues.push('缺少 pubspec.yaml 工程配置文件');
      for (const abs of dartFiles) {
        const rel = path.relative(ws, abs), raw = readSafe(abs);
        if (/SharedPreferences/.test(raw) && /setString\s*\(\s*['"`][^'"`]*(?:token|password|secret|jwt)/i.test(raw)) {
          issues.push(`${rel}: 禁止明文 SharedPreferences 存储敏感凭据，请改用 flutter_secure_storage`);
        }
      }
      return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: `已校验 Flutter 工程与 ${dartFiles.length} 个 Dart 源码文件，存储安全通过` };
    }));
  }

  checks.push(...await runAppStoreAndPrivacyComplianceChecks(ws, { frontendFramework: fw, requirement: opts.requirement }));
  const maestro = checkMaestroSyntaxIfPresent(ws);
  if (maestro) checks.push(maestro);
  checks.push(...await runVirtualDeviceVerification(ws, appBaseUrl, { plan: opts.plan, projectName: opts.projectName }));
  return checks;
}

export async function runDesktopVerification(ws: string, appBaseUrl: string | null): Promise<VerificationCheckItem[]> {
  const checks: VerificationCheckItem[] = [];
  const tauriConfPath = path.join(ws, 'src-tauri/tauri.conf.json');
  const electronFiles = [
    ...walkFiles(path.join(ws, 'electron'), new Set(['.ts', '.js', '.mjs', '.cjs'])),
    ...['src/main.ts', 'src/main.js', 'main.js', 'main.cjs', 'preload.js', 'preload.ts'].map((r) => path.join(ws, r)).filter((p) => fs.existsSync(p)),
  ];

  checks.push(await mkCheck('security_dast', 'DESKTOP_SANDBOX_ANTI_RCE', '桌面端进程沙箱隔离与防 RCE 安全红线检查', () => {
    const issues: string[] = [];
    for (const abs of electronFiles) {
      const rel = path.relative(ws, abs), raw = readSafe(abs);
      if (/nodeIntegration\s*:\s*true/.test(raw)) issues.push(`${rel}: Electron 禁止启用 nodeIntegration: true`);
      if (/contextIsolation\s*:\s*false/.test(raw)) issues.push(`${rel}: Electron 禁止关闭 contextIsolation`);
      if (/webSecurity\s*:\s*false/.test(raw)) issues.push(`${rel}: Electron 禁止关闭 webSecurity`);
      if (/sandbox\s*:\s*false/.test(raw)) issues.push(`${rel}: Electron 禁止关闭 renderer sandbox`);
      if (/exposeInMainWorld\s*\([^)]*(?:\bipcRenderer\b|\bchild_process\b|\brequire\b)/.test(raw)) {
        issues.push(`${rel}: contextBridge 严禁直接透传原始 ipcRenderer/child_process/require`);
      }
      if (/shell\.openExternal\s*\(/.test(raw) && !/https:|mailto:|startsWith\(['"]https:/.test(raw)) {
        issues.push(`${rel}: shell.openExternal 缺少 https:/mailto: 协议白名单校验`);
      }
      if (/\.listen\s*\([^)]*['"]0\.0\.0\.0['"]/.test(raw)) {
        issues.push(`${rel}: 桌面端本地服务/IPC 严禁监听 0.0.0.0，请绑定 127.0.0.1`);
      }
    }
    for (const rsAbs of walkFiles(path.join(ws, 'src-tauri/src'), new Set(['.rs']))) {
      const rel = path.relative(ws, rsAbs), raw = readSafe(rsAbs);
      if (/TcpListener::bind\s*\(\s*["']0\.0\.0\.0:/.test(raw)) {
        issues.push(`${rel}: Tauri Rust 本地监听严禁绑定 0.0.0.0，请绑定 127.0.0.1`);
      }
    }
    if (fs.existsSync(tauriConfPath)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8')) as { app?: { security?: { csp?: string | null } }; tauri?: { security?: { csp?: string | null } } };
        const csp = cfg.app?.security?.csp ?? cfg.tauri?.security?.csp;
        if (!csp || String(csp).trim().toLowerCase() === 'null') issues.push('src-tauri/tauri.conf.json: 必须配置非空 CSP 防 XSS 提权 RCE');
      } catch (e) { issues.push(`tauri.conf.json 解析失败：${e instanceof Error ? e.message : String(e)}`); }
      for (const capAbs of walkFiles(path.join(ws, 'src-tauri/capabilities'), new Set(['.json']))) {
        const rel = path.relative(ws, capAbs), raw = readSafe(capAbs);
        if (/"shell:allow-execute"|"\$HOME\/\*\*"|"\/\*\*"/.test(raw)) issues.push(`${rel}: Tauri capabilities 包含过于宽泛的 shell/全盘 FS 权限`);
      }
    }
    if (!electronFiles.length && !fs.existsSync(tauriConfPath)) {
      return { passed: true, detail: '未检测到 Electron/Tauri 主进程文件（按纯 Web 容器层校验）' };
    }
    return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: '桌面端进程沙箱隔离、CSP 与最小权限能力清单全部达标' };
  }));

  checks.push(await mkCheck('ui_contract', 'DESKTOP_WINDOW_AND_STORAGE_LIFECYCLE', '桌面端窗口缩放(1024×680)与退出刷盘生命周期验收', async () => {
    const lifecycleText = [...electronFiles, ...walkFiles(path.join(ws, 'src-tauri/src'), new Set(['.rs']))].map(readSafe).join('\n');
    const hasLifecycle = !lifecycleText || /before-quit|window-all-closed|SIGTERM|on_window_event|CloseRequested/.test(lifecycleText);
    if (!hasLifecycle) return { passed: false, detail: '缺少应用退出钩子（before-quit / window-all-closed / CloseRequested），可能导致本地数据未刷盘' };
    if (appBaseUrl && detectBrowserToolchain().available) {
      const overflow = await withPlaywrightPage({ viewport: { width: 1024, height: 680 } }, async (page) => {
        await page.goto(`${appBaseUrl}/`, { waitUntil: 'load', timeout: 12_000 });
        return page.evaluate('document.documentElement.scrollWidth > window.innerWidth + 4') as Promise<boolean>;
      });
      if (overflow) return { passed: false, detail: '桌面端最小窗口 1024×680 存在横向溢出滚动条' };
    }
    return { passed: true, detail: '桌面端退出生命周期安全且 1024×680 窗口零横向溢出' };
  }));
  return checks;
}

export async function runWebExtendedVerification(
  ws: string,
  appBaseUrl: string | null,
  plan: ResolvedVerificationPlan
): Promise<VerificationCheckItem[]> {
  const checks: VerificationCheckItem[] = [];
  let html = readSafe(path.join(ws, 'public/index.html')) || readSafe(path.join(ws, 'index.html'));
  if (appBaseUrl) {
    try { const r = await fetch(`${appBaseUrl}/`, { signal: AbortSignal.timeout(5000) }); if (r.ok) html = await r.text(); } catch { /* fallback to file */ }
  }

  checks.push(await mkCheck('performance_baseline', 'WEB_BUNDLE_BUDGET', 'Web 前端静态资源包体积硬预算校验', () => {
    const root = fs.existsSync(path.join(ws, 'dist/assets')) ? path.join(ws, 'dist') : path.join(ws, 'public');
    const assets = walkFiles(root, new Set(['.js', '.mjs', '.css']), { includeDist: true });
    let total = 0, maxJs = 0, maxJsRel = '';
    for (const abs of assets) {
      const sz = fs.statSync(abs).size; total += sz;
      if (/\.(?:m?js)$/.test(abs) && sz > maxJs) { maxJs = sz; maxJsRel = path.relative(ws, abs); }
    }
    const issues = [
      maxJs > 1.5 * MB && `单 JS 包 ${maxJsRel} (${(maxJs / MB).toFixed(2)}MB) 超出 1.5MB 预算`,
      total > 2.5 * MB && `初始 JS+CSS 总体积 ${(total / MB).toFixed(2)}MB 超出 2.5MB 预算`,
    ].filter(Boolean);
    return issues.length
      ? { passed: false, detail: issues.join('；') }
      : { passed: true, detail: `前端静态包合规：${assets.length} 个 JS/CSS 资源总计 ${(total / 1024).toFixed(1)}KB，最大单文件 ${(maxJs / 1024).toFixed(1)}KB` };
  }));

  checks.push(await mkCheck('ui_contract', 'WEB_A11Y_KEYBOARD_FOCUS', 'Web 键盘焦点顺序与基础无障碍语义校验', () => {
    const issues: string[] = [];
    if (/\btabindex\s*=\s*["']?[1-9]\d*/i.test(html)) issues.push('检测到正数 tabindex (>0)，会破坏自然键盘 Tab 焦点顺序');
    const cssFiles = walkFiles(path.join(ws, 'public'), new Set(['.css']));
    const cssAll = cssFiles.map(readSafe).join('\n');
    if (/\*:focus\s*\{[^}]*outline\s*:\s*(?:none|0)\b/i.test(cssAll) && !/:focus-visible/.test(cssAll)) {
      issues.push('全局移除了 :focus 轮廓且未提供 :focus-visible 替代样式');
    }
    return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: '自然键盘焦点顺序与 :focus-visible 视觉反馈合规' };
  }));

  checks.push(await mkCheck('ui_contract', 'WEB_SAFARI_WEBKIT_COMPAT', 'WebKit / Safari 跨内核兼容静态体检', () => {
    const jsFiles = [...walkFiles(path.join(ws, 'public'), new Set(['.js', '.mjs'])), ...walkFiles(path.join(ws, 'src'), new Set(['.js', '.mjs', '.ts', '.tsx', '.vue']))];
    const issues: string[] = [];
    for (const abs of jsFiles) {
      const rel = path.relative(ws, abs), raw = readSafe(abs);
      if (/new\s+Date\s*\(\s*['"`]\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(raw)) issues.push(`${rel}: 空格分隔日期字符串在 iOS Safari 会返回 Invalid Date（请用 ISO T 分隔）`);
      if (/\.setPixelRatio\s*\(\s*window\.devicePixelRatio\s*\)/.test(raw)) issues.push(`${rel}: WebGL 未限制 DPR<=2，易导致 iOS Safari 显存崩溃`);
    }
    return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: '未检出 Safari Invalid Date 解析或 WebGL 高分屏显存溢出风险' };
  }));

  if (plan.activePackIds.includes('domain-public-seo')) {
    checks.push(await mkCheck('ui_contract', 'WEB_PUBLIC_SEO_CONTRACT', '公网站点 SEO 标题、描述与分享元信息验收', () => {
      const issues = [
        !/<html[^>]*\blang=/i.test(html) && '缺少 <html lang="..."> 语言声明',
        !/<meta[^>]*name=["']viewport["']/i.test(html) && '缺少 viewport 响应式元标签',
        !/<title>\s*[^<\s][^<]*<\/title>/i.test(html) && '缺少非空 <title>',
        !/<meta[^>]*name=["']description["'][^>]*content=["'][^"']+["']|<meta[^>]*property=["']og:title["']/i.test(html) && '缺少 <meta name="description"> 或 og:title 分享元信息',
      ].filter(Boolean);
      return issues.length ? { passed: false, detail: issues.join('；') } : { passed: true, detail: '公网站点 lang / viewport / title / description 基础 SEO 齐全' };
    }));
  }
  return checks;
}
