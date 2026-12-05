import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { isDockerAvailable } from './sandbox.js';
import { loadProjectEnv, redactSecrets } from './security.js';
import type { DeployTarget, ProjectRecord, RunRecord } from './types.js';

const execFileAsync = promisify(execFile);

const VALID_DEPLOY_TARGETS = new Set<DeployTarget>([
  'local-sandbox',
  'docker-local',
  'webhook-cd',
  'ssh-docker',
  'eas-build',
]);

export function normalizeDeployTarget(value?: string | null): DeployTarget {
  if (value && VALID_DEPLOY_TARGETS.has(value as DeployTarget)) {
    return value as DeployTarget;
  }
  return 'local-sandbox';
}

export function validateDeployEndpoint(
  target: DeployTarget,
  rawEndpoint?: string | null
): string | null {
  const clean = rawEndpoint?.trim() || '';
  if (!clean) return null;
  if (clean.startsWith('-') || /[\r\n\0\s;&|`$]/.test(clean)) {
    throw new Error('部署目标地址包含非法字符');
  }
  if (target === 'webhook-cd') {
    if (!/^https?:\/\/[^\s]+$/i.test(clean)) {
      throw new Error('云端 CD Webhook 地址必须以 http:// 或 https:// 开头');
    }
    return clean;
  }
  if (target === 'ssh-docker') {
    if (!/^[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+(?::\/[a-zA-Z0-9._/-]+)?$/.test(clean)) {
      throw new Error('SSH 目标须为 user@host:/remote/dir 格式（例如 deploy@203.0.113.10:/srv/app）');
    }
    return clean;
  }
  return clean;
}

export interface DeployExecutionResult {
  ok: boolean;
  target: DeployTarget;
  deployedUrl: string | null;
  detail: string;
}

/**
 * Executes real external or containerized deployment according to the project's `deployTarget`,
 * with clean fallback behavior when optional local CLIs are absent.
 */
export async function executeDeployAdapter(params: {
  project: ProjectRecord;
  run: RunRecord;
  environment: 'staging' | 'production';
  releaseTag?: string | null;
}): Promise<DeployExecutionResult> {
  const { project, run, environment, releaseTag } = params;
  const target = normalizeDeployTarget(project.deployTarget);
  const env = loadProjectEnv(project.workspacePath);

  if (target === 'local-sandbox') {
    return {
      ok: true,
      target,
      deployedUrl: project.productionUrl,
      detail: `已完成 ${environment} 本地沙箱契约发布`,
    };
  }

  if (target === 'webhook-cd') {
    const url = project.deployEndpoint || process.env.FORGEFLOW_DEPLOY_WEBHOOK_URL?.trim() || '';
    if (!url) {
      return {
        ok: false,
        target,
        deployedUrl: null,
        detail: '已选择 webhook-cd 模式但未配置部署 Webhook URL',
      };
    }

    const token = env.DEPLOY_TOKEN || process.env.FORGEFLOW_DEPLOY_TOKEN || '';
    const payload = JSON.stringify({
      projectId: project.id,
      projectName: project.name,
      slug: project.slug,
      runId: run.id,
      iterationNo: run.iterationNo,
      environment,
      releaseTag: releaseTag ?? null,
      repoUrl: project.repoUrl,
      timestamp: new Date().toISOString(),
    });

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': 'ForgeFlow-Deployer/1.0',
    };
    if (token) headers.authorization = `Bearer ${token}`;
    const secret = process.env.FORGEFLOW_WEBHOOK_SECRET;
    if (secret) {
      const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
      headers['x-forgeflow-signature'] = `sha256=${sig}`;
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: payload,
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        const bodyErr = redactSecrets(await res.text().catch(() => ''));
        return {
          ok: false,
          target,
          deployedUrl: null,
          detail: `云端 CD 发布接口返回 HTTP ${res.status}：${bodyErr.slice(0, 240)}`,
        };
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        deployedUrl?: string;
        url?: string;
        status?: string;
        message?: string;
      };
      const deployedUrl = data.deployedUrl || data.url || project.productionUrl || null;
      const ok = data.ok !== false && String(data.status ?? 'ok').toLowerCase() !== 'failed';
      return {
        ok,
        target,
        deployedUrl,
        detail: ok
          ? `已触发云端 CD 发布 (${environment})${deployedUrl ? ` → ${deployedUrl}` : ''}${data.message ? `：${data.message}` : ''}`
          : `云端 CD 发布失败：${data.message ?? data.status ?? 'unknown'}`,
      };
    } catch (err) {
      return {
        ok: false,
        target,
        deployedUrl: null,
        detail: `调用云端 CD Webhook 失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  if (target === 'docker-local') {
    const dockerfilePath = path.join(project.workspacePath, 'Dockerfile');
    if (!fs.existsSync(dockerfilePath)) {
      return {
        ok: true,
        target,
        deployedUrl: project.productionUrl,
        detail: '工作区未包含 Dockerfile，已降级使用本地沙箱发布契约',
      };
    }
    if (!isDockerAvailable()) {
      return {
        ok: true,
        target,
        deployedUrl: project.productionUrl,
        detail: '宿主机 Docker Daemon 未启动，已自动降级为本地沙箱契约发布',
      };
    }
    const imageTag = `forgeflow/${project.slug}:v${run.iterationNo}`;
    try {
      await execFileAsync('docker', ['build', '-t', imageTag, '.'], {
        cwd: project.workspacePath,
        timeout: 120_000,
      });
      return {
        ok: true,
        target,
        deployedUrl: project.productionUrl,
        detail: `已构建本地生产镜像 ${imageTag} (${environment})`,
      };
    } catch (err) {
      return {
        ok: false,
        target,
        deployedUrl: null,
        detail: `Docker 镜像构建失败：${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 260)}`,
      };
    }
  }

  if (target === 'ssh-docker') {
    const endpoint = project.deployEndpoint || process.env.FORGEFLOW_SSH_DEPLOY_TARGET?.trim() || '';
    if (!endpoint) {
      return {
        ok: false,
        target,
        deployedUrl: null,
        detail: '已选择 ssh-docker 模式但未配置目标主机（user@host:/dir）',
      };
    }
    const [sshHost, remoteDir = `/srv/${project.slug}`] = endpoint.split(':');
    const safeRemoteCmd = `cd ${remoteDir} && git fetch --tags && git pull --ff-only && docker compose up -d --build`;
    try {
      await execFileAsync(
        'ssh',
        ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', sshHost!, safeRemoteCmd],
        { timeout: 120_000 }
      );
      return {
        ok: true,
        target,
        deployedUrl: project.productionUrl,
        detail: `已通过 SSH (${sshHost}) 在 ${remoteDir} 完成 Docker Compose 发布 (${environment})`,
      };
    } catch (err) {
      return {
        ok: false,
        target,
        deployedUrl: null,
        detail: `SSH 远程发布失败 (${sshHost})：${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 240)}`,
      };
    }
  }

  // eas-build (Expo EAS Cloud Build for iOS / Android)
  const expoToken = env.EXPO_TOKEN || process.env.EXPO_TOKEN || '';
  if (!expoToken) {
    return {
      ok: true,
      target,
      deployedUrl: project.productionUrl,
      detail: '未配置隔离密钥 EXPO_TOKEN，已自动降级为本地 EAS 预发清单兜底（配置后自动触发云端 iOS/Android 打包）',
    };
  }
  const easProfile = environment === 'production' ? 'production' : 'preview';
  try {
    await execFileAsync(
      'eas',
      ['build', '--platform', 'all', '--profile', easProfile, '--non-interactive', '--no-wait'],
      {
        cwd: path.join(project.workspacePath, 'app'),
        env: { ...process.env, EXPO_TOKEN: expoToken },
        timeout: 120_000,
      }
    );
    return {
      ok: true,
      target,
      deployedUrl: project.productionUrl,
      detail: `已提交 Expo EAS 云端双端构建任务 (profile=${easProfile})`,
    };
  } catch (err) {
    return {
      ok: false,
      target,
      deployedUrl: null,
      detail: `Expo EAS 构建提交失败：${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 240)}`,
    };
  }
}
