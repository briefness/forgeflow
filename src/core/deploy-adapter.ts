import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  detectWorkspaceDeployTopology,
  isSafeMigrateCommand,
  type WorkspaceDeployTopology,
} from './deploy-topology.js';
import { scanDestructiveMigrations } from './migration-guard.js';
import { ensureReleaseArtifacts, loadReleaseConfig, resolveMiniprogramCiBinary } from './release-center.js';
import { buildFeatureFlagEnv, listFeatureFlags } from './release-policy.js';
import { isDockerAvailable } from './sandbox.js';
import { buildSafeSubprocessEnv, loadProjectEnv, redactSecrets, safeExternalFetch, validateExternalHttpUrl } from './security.js';
import type { DeployTarget, ProjectRecord, RunRecord } from './types.js';

const execFileAsync = promisify(execFile);
const VALID_TARGETS = new Set<DeployTarget>(['local-sandbox', 'docker-local', 'webhook-cd', 'ssh-docker', 'eas-build', 'wechat-miniprogram-ci']);
const WECHAT_APPID_RE = /^wx[0-9a-f]{16}$/i;

export const normalizeDeployTarget = (v?: string | null): DeployTarget =>
  v && VALID_TARGETS.has(v as DeployTarget) ? (v as DeployTarget) : 'local-sandbox';

export function validateDeployEndpoint(target: DeployTarget, raw?: string | null): string | null {
  const clean = raw?.trim() || '';
  if (!clean) return null;
  if (clean.startsWith('-') || /[\r\n\0\s;&|`$]/.test(clean)) throw new Error('部署目标地址包含非法字符');
  if (target === 'webhook-cd') return validateExternalHttpUrl(clean, '云端 CD Webhook 地址');
  if (target === 'ssh-docker' && (!/^[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+(?::\/[a-zA-Z0-9._/-]+)?$/.test(clean) || clean.includes('..'))) {
    throw new Error('SSH 目标须为 user@host:/remote/dir 格式且禁止包含 .. 路径穿越（例如 deploy@203.0.113.10:/srv/app）');
  }
  return clean;
}

export interface DeployExecutionResult {
  ok: boolean;
  target: DeployTarget;
  deployedUrl: string | null;
  detail: string;
  qrDataUrl?: string | null;
  consoleUrl?: string | null;
  artifacts?: string[];
}

export async function executeWechatMiniProgramCi(params: {
  workspacePath: string;
  project: ProjectRecord;
  mode: 'preview' | 'upload';
  version?: string;
  desc?: string;
}): Promise<DeployExecutionResult> {
  const { workspacePath, project, mode } = params;
  const cfg = loadReleaseConfig(workspacePath, project);
  const env = loadProjectEnv(workspacePath);
  const appId = cfg.miniprogram.appId.trim();
  const privateKey = (env.WECHAT_CI_PRIVATE_KEY || '').trim();
  if (!WECHAT_APPID_RE.test(appId)) {
    return { ok: false, target: 'wechat-miniprogram-ci', deployedUrl: null, detail: '未配置有效的微信小程序 AppID（须为 wx 开头的 18 位正式 AppID，游客号 touristappid 无法执行真机预览或上传）' };
  }
  if (!privateKey || !/-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(privateKey)) {
    return { ok: false, target: 'wechat-miniprogram-ci', deployedUrl: null, detail: '未配置隔离密钥 WECHAT_CI_PRIVATE_KEY（请在「发布与上架中心」拖入 private.<appid>.key 文件）' };
  }
  const hydrated = ensureReleaseArtifacts(workspacePath, project, 'miniprogram', cfg);
  const mpRoot = path.join(workspacePath, 'miniprogram');
  const distDir = path.join(mpRoot, 'dist');
  const projectPath = fs.existsSync(path.join(distDir, 'app.json')) ? distDir : mpRoot;
  const ciBin = resolveMiniprogramCiBinary(workspacePath);
  if (!ciBin) {
    return {
      ok: false,
      target: 'wechat-miniprogram-ci',
      deployedUrl: null,
      artifacts: hydrated.filesWritten,
      detail: '宿主机未安装 miniprogram-ci CLI（可执行 `npm i -g miniprogram-ci` 或直接将 miniprogram/ 目录导入微信开发者工具扫码预览/上传）',
    };
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-wx-ci-'));
  try {
    const keyPath = path.join(tmpDir, `private.${appId}.key`);
    fs.writeFileSync(keyPath, privateKey, { mode: 0o600 });
    const version = (params.version || cfg.miniprogram.version || '1.0.0').trim();
    const desc = (params.desc || cfg.miniprogram.desc || `${project.name} v${version}`).trim().slice(0, 120);
    if (mode === 'preview') {
      const qrOut = path.join(tmpDir, 'preview-qr.b64');
      await execFileAsync(ciBin, [
        'preview',
        '--pp', projectPath,
        '--pkp', keyPath,
        '--appid', appId,
        '--uv', version,
        '--ud', desc,
        '--qrcode-format', 'base64',
        '--qrcode-output-dest', qrOut,
        '-r', String(cfg.miniprogram.robot || 1),
      ], { cwd: mpRoot, env: buildSafeSubprocessEnv(), timeout: 120_000 });
      const b64 = fs.existsSync(qrOut) ? fs.readFileSync(qrOut, 'utf8').trim() : '';
      const qrDataUrl = b64 ? (b64.startsWith('data:image/') ? b64 : `data:image/png;base64,${b64}`) : null;
      return {
        ok: true,
        target: 'wechat-miniprogram-ci',
        deployedUrl: null,
        qrDataUrl,
        artifacts: hydrated.filesWritten,
        detail: `已通过 miniprogram-ci 生成微信小程序真机预览二维码（AppID: ${appId}）`,
      };
    }
    await execFileAsync(ciBin, [
      'upload',
      '--pp', projectPath,
      '--pkp', keyPath,
      '--appid', appId,
      '--uv', version,
      '--ud', desc,
      '-r', String(cfg.miniprogram.robot || 1),
    ], { cwd: mpRoot, env: buildSafeSubprocessEnv(), timeout: 120_000 });
    return {
      ok: true,
      target: 'wechat-miniprogram-ci',
      deployedUrl: null,
      consoleUrl: 'https://mp.weixin.qq.com',
      artifacts: hydrated.filesWritten,
      detail: `已自动上传微信小程序 v${version} 至微信公众平台体验版，请在公众平台确认最终「提交审核」`,
    };
  } catch (err) {
    return {
      ok: false,
      target: 'wechat-miniprogram-ci',
      deployedUrl: null,
      artifacts: hydrated.filesWritten,
      detail: `微信小程序 CI ${mode === 'preview' ? '预览' : '上传'}失败：${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 260)}`,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function verifyDeployedUrlHealth(
  url: string,
  opts?: { timeoutMs?: number; retries?: number; retryDelayMs?: number }
): Promise<{ ok: boolean; statusCode: number | null; detail: string }> {
  const timeoutMs = Math.max(1000, opts?.timeoutMs ?? 8000);
  const retries = Math.max(0, Math.min(3, opts?.retries ?? 2));
  const retryDelayMs = Math.max(50, opts?.retryDelayMs ?? 300);
  let lastStatus: number | null = null;
  let lastErr = '';

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
    try {
      const r = await safeExternalFetch(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) }, '生产部署线上探针地址');
      lastStatus = r.status;
      if (r.status < 200 || r.status >= 400) {
        const snippet = redactSecrets((await r.text().catch(() => '')).slice(0, 160));
        lastErr = `HTTP ${r.status}${snippet ? `: ${snippet}` : ''}`;
        if (r.status >= 400 && r.status < 500) break;
        continue;
      }
      const ct = r.headers.get('content-type') ?? '';
      if (ct.toLowerCase().includes('application/json')) {
        const raw = (await r.text().catch(() => '')).slice(0, 8192);
        try {
          const data = JSON.parse(raw) as { ok?: boolean; status?: string };
          const st = String(data?.status ?? '').toLowerCase();
          if (data?.ok === false || ['error', 'unhealthy', 'down', 'failed'].includes(st)) {
            return { ok: false, statusCode: r.status, detail: `HTTP ${r.status} 但健康契约异常：${redactSecrets(raw).slice(0, 160)}` };
          }
        } catch { /* non-JSON body despite header */ }
      }
      return { ok: true, statusCode: r.status, detail: `生产部署线上探针健康 (HTTP ${r.status})` };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  return { ok: false, statusCode: lastStatus, detail: `生产部署线上探针失败：${lastErr || 'unknown'}` };
}

export function buildSshDockerDeployCommand(input: {
  remoteDir: string;
  releaseTag?: string | null;
  hasProdCompose: boolean;
  topology: WorkspaceDeployTopology;
}): string {
  const { remoteDir, releaseTag, hasProdCompose, topology } = input;
  const cleanTag = releaseTag?.trim() || '';
  const safeTag = cleanTag && /^[a-zA-Z0-9._/-]+$/.test(cleanTag) && !cleanTag.includes('..') && !cleanTag.startsWith('-') ? cleanTag : '';
  const gitSyncCmd = safeTag
    ? `git fetch --tags && (git checkout --detach ${safeTag} || git pull --ff-only)`
    : 'git fetch --tags && git pull --ff-only';
  const flag = hasProdCompose ? '-f docker-compose.prod.yml' : '';
  const composePrefix = flag ? `docker compose ${flag}` : 'docker compose';
  const steps = [
    `cd ${remoteDir}`,
    gitSyncCmd,
    `${composePrefix} build`,
  ];
  if (topology.database.needsSelfHostedDbContainer) {
    steps.push(`${composePrefix} up -d --wait db`);
  }
  if (topology.database.hasMigrations && isSafeMigrateCommand(topology.database.migrateCommand)) {
    const depFlag = topology.database.needsSelfHostedDbContainer ? '' : ' --no-deps';
    steps.push(`${composePrefix} run --rm${depFlag} ${topology.backendServiceName} sh -lc '${topology.database.migrateCommand}'`);
  }
  steps.push(`${composePrefix} up -d --remove-orphans`);
  return steps.join(' && ');
}

export async function executeDeployAdapter(params: {
  project: ProjectRecord; run: RunRecord; environment: 'staging' | 'production'; releaseTag?: string | null;
}): Promise<DeployExecutionResult> {
  const { project, run, environment, releaseTag } = params;
  const target = normalizeDeployTarget(project.deployTarget);
  const env = { ...loadProjectEnv(project.workspacePath), ...buildFeatureFlagEnv(project.workspacePath) };
  const featureFlags = listFeatureFlags(project.workspacePath);
  const res = (ok: boolean, detail: string, deployedUrl: string | null = ok ? project.productionUrl : null): DeployExecutionResult =>
    ({ ok, target, deployedUrl, detail });

  if (target === 'local-sandbox') return res(true, `已完成 ${environment} 本地沙箱契约发布`);

  if (target === 'webhook-cd') {
    const globalUrl = process.env.FORGEFLOW_DEPLOY_WEBHOOK_URL?.trim() || '';
    const customUrl = project.deployEndpoint?.trim() || '';
    const url = customUrl || globalUrl;
    if (!url) return res(false, '已选择 webhook-cd 模式但未配置部署 Webhook URL');

    const isDefault = Boolean(!customUrl || customUrl === globalUrl);
    const token = env.DEPLOY_TOKEN || (isDefault ? process.env.FORGEFLOW_DEPLOY_TOKEN || '' : '');
    const hmacSecret = env.WEBHOOK_SECRET || (isDefault ? process.env.FORGEFLOW_WEBHOOK_SECRET || '' : '');

    const post = async (extra: Record<string, unknown>) => {
      const payload = JSON.stringify({
        projectId: project.id, projectName: project.name, slug: project.slug, runId: run.id,
        iterationNo: run.iterationNo, environment, releaseTag: releaseTag ?? null,
        repoUrl: project.repoUrl, featureFlags, timestamp: new Date().toISOString(), ...extra,
      });
      const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'ForgeFlow-Deployer/1.0' };
      if (token) headers.authorization = `Bearer ${token}`;
      if (hmacSecret) headers['x-forgeflow-signature'] = `sha256=${crypto.createHmac('sha256', hmacSecret).update(payload).digest('hex')}`;
      const r = await safeExternalFetch(url, { method: 'POST', headers, body: payload, signal: AbortSignal.timeout(30_000) }, '云端 CD Webhook 地址');
      if (!r.ok) return { httpOk: false as const, status: r.status, error: redactSecrets(await r.text().catch(() => '')).slice(0, 240), data: {} as Record<string, unknown> };
      const data = (await r.json().catch(() => ({}))) as { ok?: boolean; deployedUrl?: string; canaryUrl?: string; url?: string; status?: string; message?: string };
      return { httpOk: true as const, status: r.status, error: '', data };
    };

    try {
      if (environment === 'production' && project.canaryEnabled) {
        const canary = await post({ phase: 'canary', trafficPercent: 10 });
        if (!canary.httpOk || canary.data.ok === false) {
          return res(false, `金丝雀灰度 10% 触发失败：${canary.httpOk ? String(canary.data.message ?? 'unknown') : `HTTP ${canary.status} ${canary.error}`}`);
        }
        const probeUrl = canary.data.canaryUrl || canary.data.deployedUrl || canary.data.url || project.productionUrl || null;
        const checks = Math.max(1, Number(process.env.FORGEFLOW_CANARY_CHECKS ?? 2) || 2);
        const intervalMs = Math.max(50, Number(process.env.FORGEFLOW_CANARY_INTERVAL_MS ?? 300) || 300);
        if (probeUrl) {
          for (let i = 0; i < checks; i++) {
            if (i > 0) await new Promise((r) => setTimeout(r, intervalMs));
            let healthy = false, errMsg = '';
            try {
              const pr = await safeExternalFetch(probeUrl, { signal: AbortSignal.timeout(8000) }, '金丝雀观测探针地址');
              healthy = pr.status >= 200 && pr.status < 500;
              if (!healthy) errMsg = `HTTP ${pr.status}`;
            } catch (e) { errMsg = e instanceof Error ? e.message : String(e); }
            if (!healthy) {
              await post({ phase: 'abort', trafficPercent: 0, reason: `Canary probe #${i + 1} failed: ${errMsg}` }).catch(() => {});
              return res(false, `金丝雀 10% 观测探针第 ${i + 1}/${checks} 次异常 (${errMsg})，已自动中止灰度并撤回流量（90% 线上用户未受影响）`);
            }
          }
        }
        const promote = await post({ phase: 'promote', trafficPercent: 100 });
        if (!promote.httpOk || promote.data.ok === false) {
          return res(false, `金丝雀全量放量 (100%) 失败：${promote.httpOk ? String(promote.data.message ?? 'unknown') : `HTTP ${promote.status}`}`);
        }
        const finalUrl = promote.data.deployedUrl || promote.data.url || canary.data.deployedUrl || canary.data.url || project.productionUrl || null;
        return res(true, `金丝雀 10% 灰度观测 ${checks} 轮全部健康，已自动放量 100% 全量上线${finalUrl ? ` → ${finalUrl}` : ''}`, finalUrl);
      }

      const full = await post({ phase: 'full', trafficPercent: 100 });
      if (!full.httpOk) return res(false, `云端 CD 发布接口返回 HTTP ${full.status}：${full.error}`);
      const d = full.data;
      const deployedUrl = d.deployedUrl || d.url || project.productionUrl || null;
      const ok = d.ok !== false && String(d.status ?? 'ok').toLowerCase() !== 'failed';
      return res(ok, ok ? `已触发云端 CD 发布 (${environment})${deployedUrl ? ` → ${deployedUrl}` : ''}${d.message ? `：${d.message}` : ''}` : `云端 CD 发布失败：${d.message ?? d.status ?? 'unknown'}`, deployedUrl);
    } catch (err) {
      return res(false, `调用云端 CD Webhook 失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (target === 'docker-local') {
    const allowDowngrade = environment !== 'production' && process.env.FORGEFLOW_ALLOW_DEPLOY_DOWNGRADE === 'true';
    if (!fs.existsSync(path.join(project.workspacePath, 'Dockerfile'))) {
      return allowDowngrade
        ? res(true, '工作区未包含 Dockerfile，已按显式降级策略使用本地沙箱发布契约')
        : res(false, '已选择 docker-local 但工作区缺少 Dockerfile，拒绝伪造发布成功（请补充 Dockerfile 或切换部署目标为 local-sandbox）');
    }
    if (!isDockerAvailable()) {
      return allowDowngrade
        ? res(true, '宿主机 Docker Daemon 未启动，已按显式降级策略使用本地沙箱发布契约')
        : res(false, '宿主机 Docker Daemon 未启动，无法执行 docker-local 镜像构建（拒绝伪造发布成功）');
    }
    const tag = `forgeflow/${project.slug}:v${run.iterationNo}`;
    try {
      await execFileAsync('docker', ['build', '-t', tag, '.'], { cwd: project.workspacePath, timeout: 120_000 });
      return res(true, `已构建本地生产镜像 ${tag} (${environment})`);
    } catch (err) {
      return res(false, `Docker 镜像构建失败：${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 260)}`);
    }
  }

  if (target === 'ssh-docker') {
    if (environment === 'production') {
      const migAudit = scanDestructiveMigrations(project.workspacePath);
      if (!migAudit.passed) {
        const preview = migAudit.findings.slice(0, 3).map((f) => `${f.file} [${f.rule}]`).join('、');
        return res(false, `检测到破坏性数据库迁移，已阻断自动生产部署（请改用 Expand-Contract 兼容迁移或人工审批）：${preview}`);
      }
    }
    const raw = project.deployEndpoint || process.env.FORGEFLOW_SSH_DEPLOY_TARGET?.trim() || '';
    if (!raw) return res(false, '已选择 ssh-docker 模式但未配置目标主机（user@host:/dir）');
    let endpoint = '';
    try { endpoint = validateDeployEndpoint('ssh-docker', raw) ?? ''; }
    catch (err) { return res(false, `SSH 部署目标校验失败：${err instanceof Error ? err.message : String(err)}`); }
    const [sshHost, remoteDir = `/srv/${project.slug}`] = endpoint.split(':');
    const cleanTag = releaseTag?.trim() || '';
    const safeTag = cleanTag && /^[a-zA-Z0-9._/-]+$/.test(cleanTag) && !cleanTag.includes('..') && !cleanTag.startsWith('-') ? cleanTag : '';
    const hasProdCompose = fs.existsSync(path.join(project.workspacePath, 'docker-compose.prod.yml'));
    const topology = detectWorkspaceDeployTopology(project.workspacePath, project);
    const remoteCmd = buildSshDockerDeployCommand({ remoteDir, releaseTag: safeTag, hasProdCompose, topology });
    const cfg = loadReleaseConfig(project.workspacePath, project);
    const liveUrl = project.productionUrl || (cfg.cloud.productionDomain.startsWith('https://') ? cfg.cloud.productionDomain : null);
    const topoNote = topology.mode === 'split-frontend-backend' ? '双容器分流' : '单容器';
    const migNote = topology.database.hasMigrations && isSafeMigrateCommand(topology.database.migrateCommand)
      ? ` · 已执行迁移 (${topology.database.migrateCommand})`
      : '';
    try {
      await execFileAsync('ssh', ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=10', sshHost!, remoteCmd], { env: buildSafeSubprocessEnv(), timeout: 120_000 });
      return res(true, `已通过 SSH (${sshHost}) 在 ${remoteDir} 完成 ${topoNote} Docker Compose 发布 (${environment}${safeTag ? ` · ${safeTag}` : ''}${hasProdCompose ? ' · 自动 HTTPS' : ''}${migNote})`, liveUrl);
    } catch (err) {
      return res(false, `SSH 远程发布失败 (${sshHost})：${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 240)}`);
    }
  }

  if (target === 'wechat-miniprogram-ci') {
    return executeWechatMiniProgramCi({
      workspacePath: project.workspacePath,
      project,
      mode: environment === 'production' ? 'upload' : 'preview',
    });
  }

  const expoToken = env.EXPO_TOKEN || process.env.EXPO_TOKEN || '';
  if (!expoToken) {
    return process.env.FORGEFLOW_ALLOW_DEPLOY_DOWNGRADE === 'true'
      ? res(true, '未配置隔离密钥 EXPO_TOKEN，已按显式降级策略生成本地 EAS 预发清单')
      : res(false, '未配置隔离密钥 EXPO_TOKEN，无法提交云端 EAS 打包（若需本地沙箱降级请切换部署目标为 local-sandbox 或设置 FORGEFLOW_ALLOW_DEPLOY_DOWNGRADE=true）');
  }
  const relCfg = loadReleaseConfig(project.workspacePath, project);
  const hydrated = ensureReleaseArtifacts(project.workspacePath, project, undefined, relCfg);
  const easProfile = environment === 'production' ? 'production' : 'preview';
  const tmpCredDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-eas-cred-'));
  try {
    const extraEnv: Record<string, string> = { EXPO_TOKEN: expoToken };
    const args = ['build', '--platform', 'all', '--profile', easProfile, '--non-interactive', '--no-wait'];
    const canSubmitIos = environment === 'production' && relCfg.mobile.autoSubmitIos && Boolean(env.APPLE_ASC_PRIVATE_KEY);
    const canSubmitAndroid = environment === 'production' && relCfg.mobile.autoSubmitAndroid && Boolean(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);
    if (canSubmitIos) {
      const p8Path = path.join(tmpCredDir, 'asc-api-key.p8');
      fs.writeFileSync(p8Path, env.APPLE_ASC_PRIVATE_KEY!, { mode: 0o600 });
      extraEnv.EXPO_APPLE_ASC_API_KEY_PATH = p8Path;
      if (relCfg.mobile.appleKeyId) extraEnv.EXPO_APPLE_ASC_API_KEY_ID = relCfg.mobile.appleKeyId;
      if (relCfg.mobile.appleIssuerId) extraEnv.EXPO_APPLE_ASC_API_KEY_ISSUER_ID = relCfg.mobile.appleIssuerId;
    }
    if (canSubmitAndroid) {
      const saPath = path.join(tmpCredDir, 'google-play-sa.json');
      fs.writeFileSync(saPath, env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON!, { mode: 0o600 });
      extraEnv.EXPO_ANDROID_SERVICE_ACCOUNT_KEY_PATH = saPath;
    }
    if (canSubmitIos || canSubmitAndroid) args.push('--auto-submit');
    await execFileAsync('eas', args, { cwd: path.join(project.workspacePath, 'app'), env: buildSafeSubprocessEnv(extraEnv), timeout: 120_000 });
    return {
      ok: true,
      target,
      deployedUrl: null,
      consoleUrl: 'https://expo.dev',
      artifacts: hydrated.filesWritten,
      detail: `已提交 Expo EAS 云端双端构建任务 (profile=${easProfile}${canSubmitIos || canSubmitAndroid ? ' · 含商店自动提审' : ''})`,
    };
  } catch (err) {
    return res(false, `Expo EAS 构建提交失败：${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 240)}`);
  } finally {
    fs.rmSync(tmpCredDir, { recursive: true, force: true });
  }
}
