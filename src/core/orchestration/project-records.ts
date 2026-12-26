import crypto from 'node:crypto';
import path from 'node:path';
import { hasExistingCodebase, sanitizeCustomCommands, validateSandboxImage } from '../brownfield.js';
import { normalizeDeployTarget, validateDeployEndpoint } from '../deploy-adapter.js';
import { normalizeDesignMode, saveImportedDesignAssets, type DesignUploadInput } from '../design-system.js';
import { validateRepoUrl } from '../git.js';
import { normalizeMobileTestTarget, validateMobileDeviceEndpoint } from '../mobile-verifier.js';
import { normalizeStackPreferences } from '../profiles/framework-catalog.js';
import { normalizeVerificationPolicy } from '../qa/verification-plan.js';
import type { StackProfile } from '../profiles/types.js';
import type { RunnerRegistry } from '../runners/registry.js';
import { validateExternalHttpUrl } from '../security.js';
import type { CreateProjectInput, ProjectRecord, UpdateProjectInput } from '../types.js';
import { sanitizeHealthPath, sanitizeStartCommand } from './incident-parser.js';

const slugify = (name: string) => {
  const ascii = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const suffix = crypto.randomBytes(2).toString('hex');
  return ascii ? `${ascii}-${suffix}` : `app-${suffix}`;
};

export const normalizeDesignCreativity = (v?: number | null): number =>
  v !== undefined && v !== null && Number.isFinite(Number(v))
    ? Math.max(0, Math.min(100, Math.round(Number(v))))
    : 50;

export function prepareProjectRecord(
  input: CreateProjectInput,
  runners: RunnerRegistry,
  workspacesRoot: string
): ProjectRecord {
  const name = input.name.trim(), requirement = input.requirement.trim();
  if (!name) throw new Error('项目名称不能为空');
  if (!requirement) throw new Error('项目需求描述不能为空');
  const runnerId = input.runnerId !== undefined && input.runnerId !== '' ? input.runnerId : runners.resolveDefaultRunnerId();
  runners.get(runnerId);
  const mobileTestTarget = normalizeMobileTestTarget(input.mobileTestTarget);
  const deployTarget = normalizeDeployTarget(input.deployTarget);
  const now = new Date().toISOString(), slug = slugify(name);
  return {
    id: crypto.randomUUID(), name, slug, requirement,
    requestedProfileId: input.requestedProfileId || 'auto', resolvedProfileId: null,
    stackPreferences: normalizeStackPreferences(input.stackPreferences),
    workspacePath: path.join(workspacesRoot, slug), runnerId,
    sandboxMode: input.sandboxMode === 'docker' ? 'docker' : 'host',
    sandboxImage: validateSandboxImage(input.sandboxImage),
    customCommands: sanitizeCustomCommands(input.customCommands),
    designMode: normalizeDesignMode(input.designMode),
    designCreativity: normalizeDesignCreativity(input.designCreativity),
    webhookUrl: input.webhookUrl?.trim() ? validateExternalHttpUrl(input.webhookUrl, 'Webhook URL') : null,
    repoUrl: input.repoUrl?.trim() ? validateRepoUrl(input.repoUrl) : null,
    gitDeliveryMode: input.gitDeliveryMode === 'pull-request' ? 'pull-request' : 'direct-push',
    canaryEnabled: Boolean(input.canaryEnabled), freezeWindows: input.freezeWindows?.trim() || null,
    mobileTestTarget, mobileDeviceEndpoint: validateMobileDeviceEndpoint(mobileTestTarget, input.mobileDeviceEndpoint),
    mobileStrictRealDevice: Boolean(input.mobileStrictRealDevice),
    verificationPolicy: normalizeVerificationPolicy(input.verificationPolicy),
    deployTarget, deployEndpoint: validateDeployEndpoint(deployTarget, input.deployEndpoint),
    appStartCommand: input.appStartCommand?.trim() ? sanitizeStartCommand(input.appStartCommand) : null,
    appHealthPath: input.appHealthPath?.trim() ? sanitizeHealthPath(input.appHealthPath) : null,
    productionUrl: input.productionUrl?.trim() ? validateExternalHttpUrl(input.productionUrl, '线上探测地址 (productionUrl)') : null,
    autoRollbackOnIncident: input.autoRollbackOnIncident ?? true, autoHotfixOnIncident: Boolean(input.autoHotfixOnIncident),
    createdBy: input.createdBy?.trim() || 'local',
    maxRepairAttempts: Math.max(1, Math.min(10, Number(input.maxRepairAttempts ?? 5))),
    maxBudgetUsd: Math.max(0.1, Math.min(200, Number(input.maxBudgetUsd ?? 5.0))),
    requirePrdGate: Boolean(input.requirePrdGate), requireGate1: input.requireGate1 ?? true,
    requireTestGate: Boolean(input.requireTestGate), requireGate2: input.requireGate2 ?? true,
    status: 'idle', latestRunId: null, createdAt: now, updatedAt: now,
  };
}

export function buildProjectSettingsPatch(
  existing: ProjectRecord,
  input: UpdateProjectInput,
  runners: RunnerRegistry
): UpdateProjectInput {
  if (input.runnerId) runners.get(input.runnerId);
  const cleanName = input.name !== undefined ? input.name.trim() : undefined;
  if (cleanName !== undefined && !cleanName) throw new Error('项目名称不能为空');
  const cleanReq = input.requirement !== undefined ? input.requirement.trim() : undefined;
  if (cleanReq !== undefined && !cleanReq) throw new Error('项目需求描述不能为空');

  const nextMobile = input.mobileTestTarget !== undefined ? normalizeMobileTestTarget(input.mobileTestTarget) : existing.mobileTestTarget;
  const nextDeploy = input.deployTarget !== undefined ? normalizeDeployTarget(input.deployTarget) : existing.deployTarget;
  return {
    name: cleanName, requirement: cleanReq,
    stackPreferences: input.stackPreferences !== undefined ? normalizeStackPreferences(input.stackPreferences) : undefined,
    runnerId: input.runnerId,
    sandboxMode: input.sandboxMode !== undefined ? (input.sandboxMode === 'docker' ? 'docker' : 'host') : undefined,
    sandboxImage: input.sandboxImage !== undefined ? validateSandboxImage(input.sandboxImage) : undefined,
    customCommands: input.customCommands !== undefined ? sanitizeCustomCommands(input.customCommands) : undefined,
    designMode: input.designMode !== undefined ? normalizeDesignMode(input.designMode) : undefined,
    designCreativity: input.designCreativity !== undefined ? normalizeDesignCreativity(input.designCreativity) : undefined,
    webhookUrl: input.webhookUrl !== undefined ? (input.webhookUrl?.trim() ? validateExternalHttpUrl(input.webhookUrl, 'Webhook URL') : null) : undefined,
    repoUrl: input.repoUrl !== undefined ? (input.repoUrl?.trim() ? validateRepoUrl(input.repoUrl) : null) : undefined,
    gitDeliveryMode: input.gitDeliveryMode !== undefined ? (input.gitDeliveryMode === 'pull-request' ? 'pull-request' : 'direct-push') : undefined,
    canaryEnabled: input.canaryEnabled,
    freezeWindows: input.freezeWindows !== undefined ? input.freezeWindows?.trim() || null : undefined,
    mobileTestTarget: input.mobileTestTarget !== undefined ? nextMobile : undefined,
    mobileDeviceEndpoint: input.mobileDeviceEndpoint !== undefined ? validateMobileDeviceEndpoint(nextMobile, input.mobileDeviceEndpoint) : input.mobileTestTarget !== undefined ? validateMobileDeviceEndpoint(nextMobile, existing.mobileDeviceEndpoint) : undefined,
    mobileStrictRealDevice: input.mobileStrictRealDevice,
    verificationPolicy: input.verificationPolicy !== undefined ? normalizeVerificationPolicy(input.verificationPolicy) : undefined,
    deployTarget: input.deployTarget !== undefined ? nextDeploy : undefined,
    deployEndpoint: input.deployEndpoint !== undefined ? validateDeployEndpoint(nextDeploy, input.deployEndpoint) : input.deployTarget !== undefined ? validateDeployEndpoint(nextDeploy, existing.deployEndpoint) : undefined,
    appStartCommand: input.appStartCommand !== undefined ? (input.appStartCommand?.trim() ? sanitizeStartCommand(input.appStartCommand) : null) : undefined,
    appHealthPath: input.appHealthPath !== undefined ? (input.appHealthPath?.trim() ? sanitizeHealthPath(input.appHealthPath) : null) : undefined,
    productionUrl: input.productionUrl !== undefined ? (input.productionUrl?.trim() ? validateExternalHttpUrl(input.productionUrl, '线上探测地址 (productionUrl)') : null) : undefined,
    autoRollbackOnIncident: input.autoRollbackOnIncident, autoHotfixOnIncident: input.autoHotfixOnIncident,
    maxRepairAttempts: input.maxRepairAttempts !== undefined ? Math.max(1, Math.min(10, Number(input.maxRepairAttempts))) : undefined,
    maxBudgetUsd: input.maxBudgetUsd !== undefined ? Math.max(0.1, Math.min(200, Number(input.maxBudgetUsd))) : undefined,
    requirePrdGate: input.requirePrdGate, requireGate1: input.requireGate1, requireTestGate: input.requireTestGate, requireGate2: input.requireGate2,
  };
}

export function applyProjectDesignImport(
  project: ProjectRecord,
  profile: StackProfile,
  designImport?: DesignUploadInput | null
): void {
  if (!designImport) return;
  saveImportedDesignAssets(project.workspacePath, designImport, {
    projectName: project.name, requirement: project.requirement,
    isBrownfield: Boolean(project.repoUrl || hasExistingCodebase(project.workspacePath)),
    targetType: profile.targetType, requestedMode: project.designMode,
  });
}
