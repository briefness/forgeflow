import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildFeatureFlagEnv, listFeatureFlags } from './release-policy.js';
import { isDockerAvailable } from './sandbox.js';
import {
  buildSafeSubprocessEnv,
  loadProjectEnv,
  redactSecrets,
  safeExternalFetch,
  validateExternalHttpUrl,
} from './security.js';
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
    return validateExternalHttpUrl(clean, '云端 CD Webhook 地址');
  }
  if (target === 'ssh-docker') {
    if (
      !/^[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+(?::\/[a-zA-Z0-9._/-]+)?$/.test(clean) ||
      clean.includes('..')
    ) {
      throw new Error('SSH 目标须为 user@host:/remote/dir 格式且禁止包含 .. 路径穿越（例如 deploy@203.0.113.10:/srv/app）');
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
  const env = {
    ...loadProjectEnv(project.workspacePath),
    ...buildFeatureFlagEnv(project.workspacePath),
  };
  const featureFlags = listFeatureFlags(project.workspacePath);

  if (target === 'local-sandbox') {
    return {
      ok: true,
      target,
      deployedUrl: project.productionUrl,
      detail: `已完成 ${environment} 本地沙箱契约发布`,
    };
  }

  if (target === 'webhook-cd') {
    const defaultGlobalUrl = process.env.FORGEFLOW_DEPLOY_WEBHOOK_URL?.trim() || '';
    const customProjectUrl = project.deployEndpoint?.trim() || '';
    const url = customProjectUrl || defaultGlobalUrl;
    if (!url) {
      return {
        ok: false,
        target,
        deployedUrl: null,
        detail: '已选择 webhook-cd 模式但未配置部署 Webhook URL',
      };
    }

    // Never send global platform FORGEFLOW_DEPLOY_TOKEN to a custom user-supplied endpoint (prevent secret exfiltration)
    const isPlatformDefaultEndpoint = Boolean(!customProjectUrl || customProjectUrl === defaultGlobalUrl);
    const token =
      env.DEPLOY_TOKEN || (isPlatformDefaultEndpoint ? process.env.FORGEFLOW_DEPLOY_TOKEN || '' : '');
    const hmacSecret =
      env.WEBHOOK_SECRET ||
      (isPlatformDefaultEndpoint ? process.env.FORGEFLOW_WEBHOOK_SECRET || '' : '');

    const postWebhook = async (extra: Record<string, unknown>) => {
      const payload = JSON.stringify({
        projectId: project.id,
        projectName: project.name,
        slug: project.slug,
        runId: run.id,
        iterationNo: run.iterationNo,
        environment,
        releaseTag: releaseTag ?? null,
        repoUrl: project.repoUrl,
        featureFlags,
        timestamp: new Date().toISOString(),
        ...extra,
      });

      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'user-agent': 'ForgeFlow-Deployer/1.0',
      };
      if (token) headers.authorization = `Bearer ${token}`;
      if (hmacSecret) {
        const sig = crypto.createHmac('sha256', hmacSecret).update(payload).digest('hex');
        headers['x-forgeflow-signature'] = `sha256=${sig}`;
      }

      const res = await safeExternalFetch(
        url,
        {
          method: 'POST',
          headers,
          body: payload,
          signal: AbortSignal.timeout(30_000),
        },
        '云端 CD Webhook 地址'
      );
      if (!res.ok) {
        const bodyErr = redactSecrets(await res.text().catch(() => ''));
        return {
          httpOk: false as const,
          status: res.status,
          error: bodyErr.slice(0, 240),
          data: {} as Record<string, unknown>,
        };
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        deployedUrl?: string;
        canaryUrl?: string;
        url?: string;
        status?: string;
        message?: string;
      };
      return { httpOk: true as const, status: res.status, error: '', data };
    };

    try {
      // Argo-Rollouts-style Progressive Canary Release (10% traffic -> health observation window -> 100% promote / 0% abort)
      if (environment === 'production' && project.canaryEnabled) {
        const canaryRes = await postWebhook({ phase: 'canary', trafficPercent: 10 });
        if (!canaryRes.httpOk || canaryRes.data.ok === false) {
          return {
            ok: false,
            target,
            deployedUrl: null,
            detail: `金丝雀灰度 10% 触发失败：${canaryRes.httpOk ? String(canaryRes.data.message ?? 'unknown') : `HTTP ${canaryRes.status} ${canaryRes.error}`}`,
          };
        }

        const canaryProbeUrl =
          canaryRes.data.canaryUrl ||
          canaryRes.data.deployedUrl ||
          canaryRes.data.url ||
          project.productionUrl ||
          null;
        const canaryChecks = Math.max(1, Number(process.env.FORGEFLOW_CANARY_CHECKS ?? 2) || 2);
        const canaryIntervalMs = Math.max(
          50,
          Number(process.env.FORGEFLOW_CANARY_INTERVAL_MS ?? 300) || 300
        );

        if (canaryProbeUrl) {
          for (let idx = 0; idx < canaryChecks; idx += 1) {
            if (idx > 0) {
              await new Promise((r) => setTimeout(r, canaryIntervalMs));
            }
            let probeHealthy = false;
            let probeErr = '';
            try {
              const pr = await safeExternalFetch(
                canaryProbeUrl,
                { signal: AbortSignal.timeout(8000) },
                '金丝雀观测探针地址'
              );
              probeHealthy = pr.status >= 200 && pr.status < 500;
              if (!probeHealthy) probeErr = `HTTP ${pr.status}`;
            } catch (e) {
              probeErr = e instanceof Error ? e.message : String(e);
            }
            if (!probeHealthy) {
              await postWebhook({
                phase: 'abort',
                trafficPercent: 0,
                reason: `Canary probe #${idx + 1} failed: ${probeErr}`,
              }).catch(() => {});
              return {
                ok: false,
                target,
                deployedUrl: null,
                detail: `金丝雀 10% 观测探针第 ${idx + 1}/${canaryChecks} 次异常 (${probeErr})，已自动中止灰度并撤回流量（90% 线上用户未受影响）`,
              };
            }
          }
        }

        const promoteRes = await postWebhook({ phase: 'promote', trafficPercent: 100 });
        if (!promoteRes.httpOk || promoteRes.data.ok === false) {
          return {
            ok: false,
            target,
            deployedUrl: null,
            detail: `金丝雀全量放量 (100%) 失败：${promoteRes.httpOk ? String(promoteRes.data.message ?? 'unknown') : `HTTP ${promoteRes.status}`}`,
          };
        }
        const finalUrl =
          promoteRes.data.deployedUrl ||
          promoteRes.data.url ||
          canaryRes.data.deployedUrl ||
          canaryRes.data.url ||
          project.productionUrl ||
          null;
        return {
          ok: true,
          target,
          deployedUrl: finalUrl,
          detail: `金丝雀 10% 灰度观测 ${canaryChecks} 轮全部健康，已自动放量 100% 全量上线${finalUrl ? ` → ${finalUrl}` : ''}`,
        };
      }

      const fullRes = await postWebhook({ phase: 'full', trafficPercent: 100 });
      if (!fullRes.httpOk) {
        return {
          ok: false,
          target,
          deployedUrl: null,
          detail: `云端 CD 发布接口返回 HTTP ${fullRes.status}：${fullRes.error}`,
        };
      }
      const data = fullRes.data;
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
    const rawEndpoint =
      project.deployEndpoint || process.env.FORGEFLOW_SSH_DEPLOY_TARGET?.trim() || '';
    if (!rawEndpoint) {
      return {
        ok: false,
        target,
        deployedUrl: null,
        detail: '已选择 ssh-docker 模式但未配置目标主机（user@host:/dir）',
      };
    }
    let endpoint: string;
    try {
      endpoint = validateDeployEndpoint('ssh-docker', rawEndpoint) ?? '';
    } catch (err) {
      return {
        ok: false,
        target,
        deployedUrl: null,
        detail: `SSH 部署目标校验失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
    const [sshHost, remoteDir = `/srv/${project.slug}`] = endpoint.split(':');
    const safeRemoteCmd = `cd ${remoteDir} && git fetch --tags && git pull --ff-only && docker compose up -d --build`;
    try {
      await execFileAsync(
        'ssh',
        [
          '-o',
          'BatchMode=yes',
          '-o',
          'StrictHostKeyChecking=accept-new',
          '-o',
          'ConnectTimeout=10',
          sshHost!,
          safeRemoteCmd,
        ],
        {
          env: buildSafeSubprocessEnv(),
          timeout: 120_000,
        }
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
        env: buildSafeSubprocessEnv({ EXPO_TOKEN: expoToken }),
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
