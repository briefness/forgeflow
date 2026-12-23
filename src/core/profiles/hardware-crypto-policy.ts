/**
 * Pure browser-safe Hardware Cryptography Policy Engine (`src/core/profiles/hardware-crypto-policy.ts`).
 * Zero `node:*` imports so both server planners and Vite web UI can consume it directly.
 */
import type { TargetType } from '../types.js';
import type { TerminalFormFactor } from './terminal-standards.js';

export type HardwareCryptoTier = 'standard' | 'elevated' | 'financial_strict';

export type HardwareCryptoCapability =
  | 'webauthn-passkey'
  | 'dpop-non-extractable'
  | 'kms-hsm-envelope'
  | 'secure-enclave-strongbox'
  | 'tauri-os-keyring'
  | 'mp-soter-biometric'
  | 'hardware-tx-stepup'
  | 'device-attestation';

export interface HardwareCryptoPolicy {
  tier: HardwareCryptoTier;
  labelZh: string;
  labelEn: string;
  rationaleZh: string;
  rationaleEn: string;
  capabilities: HardwareCryptoCapability[];
  enableServerKmsEnvelope: boolean;
  requireHardwareKmsInProd: boolean;
  enableWebAuthn: boolean;
  enableDpop: boolean;
  enableTxStepUp: boolean;
  enableDeviceAttestation: boolean;
  enableMobileHardwareVault: boolean;
  enableDesktopKeyring: boolean;
  enableMiniProgramSoter: boolean;
}

const EXPLICIT_HW_CRYPTO_RE =
  /硬件加密|硬件密钥|安全芯片|passkey|webauthn|fido2|yubikey|secure\s*enclave|strongbox|\bhsm\b|\bkms\b|\btpm\b|机密计算|\btee\b|生物识别签名|硬件签名|dpop/i;

const FINANCIAL_STRICT_RE =
  /交易平台|交易所|钱包|托管|支付|清算|结算|银行|证券|资金|custody|vault|exchange|trading|payment|settlement|banking|\bhsm\b|strongbox|secure\s*enclave|机密计算|\btee\b/i;

const ELEVATED_SECURITY_RE =
  /医疗|病历|政务|隐私|合规|多租户|企业后台|权限管理|密钥管理|身份认证|单点登录|hipaa|gdpr|sso|iam|rbac|passkey|webauthn|fido2|\bkms\b|\btpm\b|硬件加密|硬件密钥|生物识别/i;

export function resolveHardwareCryptoPolicy(params: {
  requirement: string;
  targetType: TargetType;
  architectureId: string;
  terminalFormFactor: TerminalFormFactor;
  isStaticMockOnly?: boolean;
}): HardwareCryptoPolicy {
  const { requirement, targetType, architectureId, terminalFormFactor, isStaticMockOnly = false } = params;
  const text = requirement || '';
  const explicitHw = EXPLICIT_HW_CRYPTO_RE.test(text);

  if (isStaticMockOnly && !explicitHw) {
    return {
      tier: 'standard',
      labelZh: '标准加密',
      labelEn: 'Standard Crypto',
      rationaleZh: '纯前端静态展示站无需服务端 KMS/HSM 或硬件密钥芯片，避免过度工程化。',
      rationaleEn: 'Static showcase requires no server KMS/HSM or hardware key chip, avoiding unnecessary complexity.',
      capabilities: [],
      enableServerKmsEnvelope: false,
      requireHardwareKmsInProd: false,
      enableWebAuthn: false,
      enableDpop: false,
      enableTxStepUp: false,
      enableDeviceAttestation: false,
      enableMobileHardwareVault: false,
      enableDesktopKeyring: false,
      enableMiniProgramSoter: false,
    };
  }

  let tier: HardwareCryptoTier = 'standard';
  if (!isStaticMockOnly && (architectureId === 'financial-zero-trust-ledger' || FINANCIAL_STRICT_RE.test(text))) {
    tier = 'financial_strict';
  } else if (!isStaticMockOnly && (architectureId === 'privacy-hardened-rbac' || ELEVATED_SECURITY_RE.test(text))) {
    tier = 'elevated';
  } else if (isStaticMockOnly && explicitHw) {
    tier = 'elevated';
  }

  if (tier === 'standard') {
    return {
      tier: 'standard',
      labelZh: '标准加密',
      labelEn: 'Standard Crypto',
      rationaleZh: '常规业务保持轻量零额外硬件依赖（严格 CSP + 参数化 SQL + 标准 TLS 即可满足）。',
      rationaleEn: 'Standard app keeps zero extra hardware dependency (strict CSP, parameterized SQL, and TLS suffice).',
      capabilities: [],
      enableServerKmsEnvelope: false,
      requireHardwareKmsInProd: false,
      enableWebAuthn: false,
      enableDpop: false,
      enableTxStepUp: false,
      enableDeviceAttestation: false,
      enableMobileHardwareVault: false,
      enableDesktopKeyring: false,
      enableMiniProgramSoter: false,
    };
  }

  const isWebOrDesktop = terminalFormFactor === 'web' || terminalFormFactor === 'desktop';
  const isMobileNativeOrCross =
    terminalFormFactor === 'native-ios'
    || terminalFormFactor === 'native-android'
    || terminalFormFactor === 'mobile-cross'
    || terminalFormFactor === 'hybrid-mobile';

  const enableServerKmsEnvelope = !isStaticMockOnly;
  const requireHardwareKmsInProd = tier === 'financial_strict' && enableServerKmsEnvelope;
  const enableWebAuthn = isWebOrDesktop || targetType === 'api';
  const enableDpop = isWebOrDesktop || terminalFormFactor === 'hybrid-mobile';
  const enableTxStepUp = tier === 'financial_strict';
  const enableDeviceAttestation =
    tier === 'financial_strict' && (targetType === 'mobile' || targetType === 'api' || targetType === 'desktop');
  const enableMobileHardwareVault = isMobileNativeOrCross;
  const enableDesktopKeyring = terminalFormFactor === 'desktop';
  const enableMiniProgramSoter = terminalFormFactor === 'miniprogram';

  const capabilities: HardwareCryptoCapability[] = [];
  if (enableServerKmsEnvelope) capabilities.push('kms-hsm-envelope');
  if (enableWebAuthn) capabilities.push('webauthn-passkey');
  if (enableDpop) capabilities.push('dpop-non-extractable');
  if (enableTxStepUp) capabilities.push('hardware-tx-stepup');
  if (enableDeviceAttestation) capabilities.push('device-attestation');
  if (enableMobileHardwareVault) capabilities.push('secure-enclave-strongbox');
  if (enableDesktopKeyring) capabilities.push('tauri-os-keyring');
  if (enableMiniProgramSoter) capabilities.push('mp-soter-biometric');

  if (tier === 'financial_strict') {
    return {
      tier,
      labelZh: '金融级硬件加密',
      labelEn: 'Financial Hardware Crypto',
      rationaleZh: '识别到资金/交易/托管或显式 HSM/TEE 需求，已按需启用 KMS/HSM 信封加密（生产 fail-closed）、Passkey/交易硬件二次签名、DPoP 不可导出密钥与设备证明。',
      rationaleEn: 'Financial/custody or explicit HSM/TEE signals detected: enabled KMS/HSM envelope (fail-closed in prod), Passkey/tx step-up signing, non-extractable DPoP, and device attestation.',
      capabilities,
      enableServerKmsEnvelope,
      requireHardwareKmsInProd,
      enableWebAuthn,
      enableDpop,
      enableTxStepUp,
      enableDeviceAttestation,
      enableMobileHardwareVault,
      enableDesktopKeyring,
      enableMiniProgramSoter,
    };
  }

  return {
    tier,
    labelZh: '增强硬件加密',
    labelEn: 'Elevated Hardware Crypto',
    rationaleZh: '识别到隐私/医疗/政务/多租户 RBAC 或显式硬件认证需求，已按需启用可插拔 KMS 信封加密、Passkey/WebAuthn 与终端硬件密钥库。',
    rationaleEn: 'Privacy/medical/RBAC or explicit hardware-auth signals detected: enabled pluggable KMS envelope encryption, Passkey/WebAuthn, and terminal hardware keystore.',
    capabilities,
    enableServerKmsEnvelope,
    requireHardwareKmsInProd,
    enableWebAuthn,
    enableDpop,
    enableTxStepUp,
    enableDeviceAttestation,
    enableMobileHardwareVault,
    enableDesktopKeyring,
    enableMiniProgramSoter,
  };
}
