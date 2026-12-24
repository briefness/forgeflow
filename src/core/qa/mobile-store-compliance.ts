import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { VerificationCheckItem } from '../runtime-verifier.js';
import { stripCommentsStringsAndRegex } from '../security.js';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'data', '.pipeline', 'tests', 'test', '__tests__', 'build']);
const CLIENT_CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.vue', '.wxml', '.swift', '.kt', '.java', '.dart']);
const STYLE_EXTS = new Set(['.css', '.wxss', '.scss', '.less']);

const MANDATORY_LOGIN_GATE_RE = /内网|后台管理|管理后台|内部员工|仅限登录|强制登录|专属后台|enterprise\s+internal|admin\s+portal|staff\s+only/i;
const ACCOUNT_REGISTRATION_RE = /\/api\/auth\/register|\/api\/users\/register|\/api\/signup|\bsignUp\s*\(|\bregisterAccount\s*\(|注册账号|立即注册/i;
const ACCOUNT_DELETION_RE = /注销账号|删除账号|删除账户|注销账户|\bdeleteAccount\b|\bcancelAccount\b|\bdestroyAccount\b|\/api\/(?:account|auth\/account|users\/me)\b[\s\S]{0,120}\bDELETE\b/i;

const IOS_PLIST_SPECS: Array<{ key: string; label: string; apiRe: RegExp; importRe?: RegExp }> = [
  {
    key: 'NSCameraUsageDescription',
    label: '相机',
    apiRe: /\b(?:launchCameraAsync|requestCameraPermissionsAsync|takePictureAsync|CameraView|RNCamera|AVCaptureDevice|getPhoto)\b/,
    importRe: /from\s+['"]expo-camera['"]/,
  },
  {
    key: 'NSLocationWhenInUseUsageDescription',
    label: '定位',
    apiRe: /\b(?:requestForegroundPermissionsAsync|getCurrentPositionAsync|watchPositionAsync|CLLocationManager|Geolocation\.getCurrentPosition)\b|navigator\.geolocation\./,
    importRe: /from\s+['"]expo-location['"]/,
  },
  {
    key: 'NSBluetoothAlwaysUsageDescription',
    label: '蓝牙',
    apiRe: /\b(?:BleManager|CBCentralManager|requestDevice|openBluetoothAdapter|BluetoothLe)\b|navigator\.bluetooth\./,
  },
  {
    key: 'NSFaceIDUsageDescription',
    label: '面容/生物识别',
    apiRe: /\b(?:LocalAuthentication\.authenticateAsync|LAContext|BiometricAuth|authenticateAsync)\b/,
    importRe: /from\s+['"]expo-local-authentication['"]/,
  },
  {
    key: 'NSMicrophoneUsageDescription',
    label: '麦克风',
    apiRe: /\b(?:Audio\.requestPermissionsAsync|AVAudioSession|requestRecordPermission)\b/,
  },
  {
    key: 'NSPhotoLibraryUsageDescription',
    label: '相册',
    apiRe: /\b(?:launchImageLibraryAsync|requestMediaLibraryPermissionsAsync|PHPhotoLibrary|MediaLibrary\.getAssetsAsync)\b/,
    importRe: /from\s+['"]expo-media-library['"]/,
  },
];

export interface ComplianceFileEntry {
  relPath: string;
  content: string;
}

export function allowsMandatoryLoginGate(requirement?: string): boolean {
  return Boolean(requirement && MANDATORY_LOGIN_GATE_RE.test(requirement));
}

function readSafe(abs: string): string {
  try {
    return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
  } catch {
    return '';
  }
}

function stripCommentsOnly(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function readEffectiveRequirement(ws: string, explicit?: string): string {
  if (explicit && explicit.trim()) return explicit;
  return readSafe(path.join(ws, '.pipeline/01-prd.md')).slice(0, 4000);
}

function walkFiles(root: string, exts: Set<string>): string[] {
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  const visit = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) visit(abs);
      else if (e.isFile() && exts.has(path.extname(e.name).toLowerCase())) out.push(abs);
    }
  };
  visit(root);
  return out;
}

function isRootEntryFile(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/');
  return /(?:^|\/)(?:App\.(?:tsx|jsx|vue|ts|js)|app\.(?:ts|js)|pages\/index\/index\.(?:tsx|jsx|ts|js|vue))$/.test(norm);
}

function isMeaningfulUsageDescription(val: unknown): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (trimmed.length < 6) return false;
  if (/^(?:todo|tbd|test|placeholder|xxx|none|n\/a|\.\.\.)$/i.test(trimmed)) return false;
  return true;
}

function extractPlistDescriptions(ws: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const rel of ['app/app.json', 'app.json']) {
    const abs = path.join(ws, rel);
    if (!fs.existsSync(abs)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(abs, 'utf8')) as {
        expo?: { ios?: { infoPlist?: Record<string, unknown> } };
        ios?: { infoPlist?: Record<string, unknown> };
      };
      const plist = parsed.expo?.ios?.infoPlist ?? parsed.ios?.infoPlist;
      if (plist && typeof plist === 'object') {
        for (const [k, v] of Object.entries(plist)) {
          if (typeof v === 'string') map[k] = v;
        }
      }
    } catch { /* ignore malformed json */ }
  }
  const plistFiles = walkFiles(path.join(ws, 'ios'), new Set(['.plist']));
  for (const abs of plistFiles) {
    if (!/\/Info\.plist$/i.test(abs.replace(/\\/g, '/'))) continue;
    const xml = readSafe(abs);
    for (const m of xml.matchAll(/<key>\s*(NS[A-Za-z]+UsageDescription)\s*<\/key>\s*<string>([\s\S]*?)<\/string>/gi)) {
      if (m[1] && m[2]) map[m[1]] = m[2].trim();
    }
  }
  return map;
}

export function detectPrivacyAndAuthViolations(
  files: ComplianceFileEntry[],
  serverCode: string,
  opts: { requirement?: string; isMiniProgram: boolean }
): string[] {
  const issues: string[] = [];
  const allowGate = allowsMandatoryLoginGate(opts.requirement);

  for (const f of files) {
    const ext = path.extname(f.relPath).toLowerCase();
    if (STYLE_EXTS.has(ext) || ext === '.json' || ext === '.plist') continue;
    const noComments = stripCommentsOnly(f.content);
    const codeOnly = ext === '.wxml' ? '' : stripCommentsStringsAndRegex(f.content, ext);

    // Rule 1: No first-paint forced login wall or launch-time permission popup (unless enterprise/admin tool)
    if (!allowGate) {
      if (isRootEntryFile(f.relPath)) {
        const hasIfLoginGate = /if\s*\(\s*!\s*\(?\s*(?:token|authToken|accessToken|user|currentUser|session|isLoggedIn|authed)\b[\s\S]{0,80}\breturn\s*(?:\(\s*)?<(?:Login|SignIn|Auth)(?:Screen|Page|View|Modal|Form|Gate)?\b/.test(noComments);
        const hasTernaryLoginGate = /\breturn\s*(?:\(\s*)?!?\s*(?:token|authToken|accessToken|user|currentUser|session|isLoggedIn|authed)\b[^;]{0,80}\?\s*(?:\(\s*)?<(?:Login|SignIn|Auth)(?:Screen|Page|View|Modal|Form|Gate)?\b/.test(noComments);
        if (hasIfLoginGate || hasTernaryLoginGate) {
          issues.push(`${f.relPath}: 首屏未登录直接强制拦截至登录页，不符合微信 5.17 / App Store 5.1.1 游客先浏览原则`);
        }
      }
      if (opts.isMiniProgram && codeOnly) {
        if (/\bonLaunch\s*(?:\([^)]*\)\s*\{|:\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{|:\s*function\s*\([^)]*\)\s*\{)[\s\S]{0,400}\b(?:wx|Taro|uni)\s*\.\s*(?:authorize|getLocation|chooseMedia|scanCode)\s*\(/.test(codeOnly)) {
          issues.push(`${f.relPath}: onLaunch 启动阶段直接申请敏感授权，应延后至用户触发对应功能时按需申请`);
        }
      }
      if (!opts.isMiniProgram && codeOnly && isRootEntryFile(f.relPath)) {
        if (/\buseEffect\s*\([\s\S]{0,360}\b(?:requestForegroundPermissionsAsync|requestCameraPermissionsAsync|requestPermissionsAsync|authenticateAsync)\s*\([\s\S]{0,200},\s*\[\s*\]\s*\)/.test(codeOnly)) {
          issues.push(`${f.relPath}: 根组件挂载时立即弹出系统权限/生物识别弹窗，违反 App Store 5.1.1 延迟申请原则`);
        }
      }
    }

    // Rule 2: Privacy policy checkbox must NEVER default to checked (MIIT compliance)
    if (/(?:agreed|privacyAgreed|acceptedTerms|agreePrivacy|termsAccepted|policyAgreed)\s*\]\s*=\s*useState\s*(?:<[^>]+>)?\s*\(\s*true\s*\)/i.test(noComments)) {
      issues.push(`${f.relPath}: 隐私政策/用户协议勾选状态默认值严禁为 useState(true)，必须默认未勾选（useState(false)）`);
    }
    if (/\b(?:agreed|privacyAgreed|acceptedTerms|agreePrivacy|termsAccepted|policyAgreed)\s*:\s*true\b/i.test(noComments)) {
      issues.push(`${f.relPath}: 隐私政策/用户协议默认状态严禁为 true，必须默认未勾选`);
    }
    for (const tagMatch of noComments.matchAll(/<(?:input|checkbox|Switch)\b([^>]*)>/gi)) {
      const attrs = tagMatch[1] ?? '';
      if (!/(?:privacy|terms|agreement|consent|协议|隐私)/i.test(attrs)) continue;
      if (/\bdefaultChecked\b(?:\s*=\s*(?:\{\s*true\s*\}|["']true["']))?/i.test(attrs) && !/defaultChecked\s*=\s*\{\s*false\s*\}/i.test(attrs)) {
        issues.push(`${f.relPath}: 隐私/协议勾选框禁止设置 defaultChecked 默认勾选`);
        break;
      }
      if (/\bchecked\s*=\s*(?:\{\s*true\s*\}|["']true["']|["']checked["'])/i.test(attrs) || /(?:^|\s)checked(?=\s|$|\/)/i.test(attrs)) {
        issues.push(`${f.relPath}: 隐私/协议勾选框禁止默认勾选（checked=true），须由用户主动勾选`);
        break;
      }
    }
  }

  // Rule 3: App Store 5.1.1(v) — Account deletion required ONLY when registration exists in non-Mini-Program apps
  if (!opts.isMiniProgram) {
    const combined = `${files.map((f) => stripCommentsOnly(f.content)).join('\n')}\n${stripCommentsOnly(serverCode)}`;
    if (ACCOUNT_REGISTRATION_RE.test(combined) && !ACCOUNT_DELETION_RE.test(combined)) {
      issues.push('检测到账号注册功能，但未提供「注销账号 / 删除账号」入口或 deleteAccount 接口（违反 App Store 5.1.1(v) 审核要求）');
    }
  }

  return issues;
}

export async function runMiniProgramPlatformBaselineChecks(
  ws: string,
  clientFiles: string[],
  requirement?: string
): Promise<VerificationCheckItem[]> {
  const effReq = readEffectiveRequirement(ws, requirement);
  const entries: ComplianceFileEntry[] = clientFiles.map((abs) => ({
    relPath: path.relative(ws, abs).replace(/\\/g, '/'),
    content: readSafe(abs),
  }));
  const checks: VerificationCheckItem[] = [];

  // Check 1: Host API deprecation, 10-level page stack, and 100vh viewport
  const t1 = performance.now();
  const hostIssues: string[] = [];
  let navigateToCount = 0;
  let hasGetCurrentPages = false;
  for (const e of entries) {
    const ext = path.extname(e.relPath).toLowerCase();
    const noComments = stripCommentsOnly(e.content);
    if (STYLE_EXTS.has(ext)) {
      if (/\b100vh\b/i.test(noComments) && !/\b100dvh\b/i.test(noComments)) {
        hostIssues.push(`${e.relPath}: 样式使用了 100vh 但缺少 100dvh 动态视口兜底`);
      }
      continue;
    }
    if (ext === '.wxml' || ext === '.vue') {
      if (/open-type\s*=\s*["']getUserInfo["']/i.test(noComments)) {
        hostIssues.push(`${e.relPath}: 禁用已废弃的 open-type="getUserInfo"，请改用头像昵称填写能力（chooseAvatar + nickname）`);
      }
    }
    if (ext !== '.wxml') {
      const codeOnly = stripCommentsStringsAndRegex(e.content, ext);
      if (/\b(?:wx|Taro|uni)\s*\.\s*getUserProfile\s*\(/.test(codeOnly)) {
        hostIssues.push(`${e.relPath}: 禁用已废弃的 getUserProfile()，请改用 chooseAvatar + nickname 能力`);
      }
      const navHits = codeOnly.match(/\b(?:wx|Taro|uni)\s*\.\s*navigateTo\s*\(/g);
      if (navHits) navigateToCount += navHits.length;
      if (/\bgetCurrentPages\s*\(/.test(codeOnly)) hasGetCurrentPages = true;
    }
  }
  if (navigateToCount >= 3 && !hasGetCurrentPages) {
    hostIssues.push(`检测到 ${navigateToCount} 处 navigateTo 跳转但缺少 getCurrentPages().length >= 10 的 redirectTo 兜底，易触发小程序 10 层页面栈上限`);
  }
  checks.push({
    dimension: 'ui_contract',
    id: 'MP_HOST_API_AND_STACK_RULES',
    title: '小程序宿主 API 废弃接口、页面栈上限与视口规范检查',
    passed: hostIssues.length === 0,
    durationMs: Number((performance.now() - t1).toFixed(2)),
    detail: hostIssues.length
      ? hostIssues.join('；')
      : `已扫描 ${entries.length} 个小程序文件：无废弃用户信息接口、页面栈保护合规、动态视口达标`,
  });

  // Check 2: Privacy & Auth compliance
  const t2 = performance.now();
  const privacyIssues = detectPrivacyAndAuthViolations(entries, '', { requirement: effReq, isMiniProgram: true });
  checks.push({
    dimension: 'security_dast',
    id: 'MP_PRIVACY_AND_AUTH_COMPLIANCE',
    title: '小程序隐私协议默认未勾选与反强制登录合规检查',
    passed: privacyIssues.length === 0,
    durationMs: Number((performance.now() - t2).toFixed(2)),
    detail: privacyIssues.length
      ? privacyIssues.join('；')
      : allowsMandatoryLoginGate(effReq)
        ? '内部/管理端需求豁免游客首屏，隐私协议与按需授权合规'
        : '首屏免强制登录、无启动弹窗授权、隐私协议默认未勾选',
  });

  return checks;
}

export async function runAppStoreAndPrivacyComplianceChecks(
  ws: string,
  opts: { frontendFramework?: string; requirement?: string }
): Promise<VerificationCheckItem[]> {
  const effReq = readEffectiveRequirement(ws, opts.requirement);
  const scanDirs = ['app', 'src', 'lib', 'Sources', 'ios'];
  const allExts = new Set([...CLIENT_CODE_EXTS, ...STYLE_EXTS]);
  const clientAbs = scanDirs.flatMap((d) => walkFiles(path.join(ws, d), allExts))
    .filter((abs) => !/(?:^|\/)(?:server|backend|api-server|service)\.(?:m?js|ts)$/i.test(path.relative(ws, abs).replace(/\\/g, '/')));

  const entries: ComplianceFileEntry[] = clientAbs.map((abs) => ({
    relPath: path.relative(ws, abs).replace(/\\/g, '/'),
    content: readSafe(abs),
  }));
  const serverCode = ['src/server.mjs', 'backend/src/api.mjs', 'src/service.mjs']
    .map((r) => readSafe(path.join(ws, r)))
    .join('\n');

  const checks: VerificationCheckItem[] = [];

  // Check 1: App Store 5.1.1 / MIIT privacy & account deletion
  const t1 = performance.now();
  const privacyIssues = detectPrivacyAndAuthViolations(entries, serverCode, { requirement: effReq, isMiniProgram: false });
  checks.push({
    dimension: 'security_dast',
    id: 'MOBILE_STORE_REVIEW_AND_PRIVACY',
    title: 'App Store 5.1.1 与工信部隐私合规检查（登录墙/勾选/注销）',
    passed: privacyIssues.length === 0,
    durationMs: Number((performance.now() - t1).toFixed(2)),
    detail: privacyIssues.length
      ? privacyIssues.join('；')
      : allowsMandatoryLoginGate(effReq)
        ? '内部/管理端需求豁免游客首屏，隐私勾选与注销规范通过'
        : '隐私协议默认未勾选、首屏无强制登录墙/启动授权弹窗，账号注销契约达标',
  });

  // Check 2: iOS NS*UsageDescription plist sync (ON-DEMAND only when hardware APIs are actually called)
  const usedSpecs = IOS_PLIST_SPECS.filter((spec) =>
    entries.some((e) => {
      const ext = path.extname(e.relPath).toLowerCase();
      if (STYLE_EXTS.has(ext) || ext === '.json' || ext === '.plist') return false;
      const codeOnly = stripCommentsStringsAndRegex(e.content, ext);
      if (spec.apiRe.test(codeOnly)) return true;
      if (spec.importRe && spec.importRe.test(stripCommentsOnly(e.content))) return true;
      return false;
    })
  );
  if (usedSpecs.length > 0) {
    const t2 = performance.now();
    const plistMap = extractPlistDescriptions(ws);
    const missing = usedSpecs.filter((s) => !isMeaningfulUsageDescription(plistMap[s.key]));
    checks.push({
      dimension: 'security_dast',
      id: 'MOBILE_IOS_PERMISSION_PLIST_SYNC',
      title: 'iOS 硬件权限描述（NS*UsageDescription）同步校验',
      passed: missing.length === 0,
      durationMs: Number((performance.now() - t2).toFixed(2)),
      detail: missing.length
        ? `检测到调用 ${missing.map((m) => m.label).join('/')} API，但缺少有效 iOS Info.plist 权限描述：${missing.map((m) => m.key).join(', ')}（请在 app/app.json 的 expo.ios.infoPlist 或 ios/Info.plist 中补充 >= 6 字的说明）`
        : `已校验 ${usedSpecs.map((s) => `${s.label}(${s.key})`).join('、')} 权限描述齐全且有效`,
    });
  }

  // Check 3: Mobile viewport 100vh check on client CSS files
  const t3 = performance.now();
  const vpIssues: string[] = [];
  for (const e of entries) {
    if (!STYLE_EXTS.has(path.extname(e.relPath).toLowerCase())) continue;
    const noComments = stripCommentsOnly(e.content);
    if (/\b100vh\b/i.test(noComments) && !/\b100dvh\b/i.test(noComments)) {
      vpIssues.push(`${e.relPath}: 使用了 100vh 但缺少 100dvh 动态视口兜底（iOS/Android 地址栏弹出易被遮挡）`);
    }
  }
  checks.push({
    dimension: 'ui_contract',
    id: 'MOBILE_VIEWPORT_AND_TOUCH_UX',
    title: '移动端动态视口（100dvh）与触控体验规范检查',
    passed: vpIssues.length === 0,
    durationMs: Number((performance.now() - t3).toFixed(2)),
    detail: vpIssues.length ? vpIssues.join('；') : '移动端样式视口单位合规（无裸用 100vh）',
  });

  return checks;
}
