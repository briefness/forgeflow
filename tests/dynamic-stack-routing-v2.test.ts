import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractRequirementProfile,
  resolveFrameworkPlan,
} from '../src/core/profiles/framework-catalog.js';
import { detectMixedUiLibraries } from '../src/core/quality-gate.js';

function makeTmpDir(prefix = 'ff-stack-v2-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Dynamic Tech-Stack Selection Engine v2', () => {
  it('extracts structured 6D RequirementProfile across diverse domains', () => {
    const seo = extractRequirementProfile({
      requirement: '做个注重 SEO 的企业官网，复用现有代码库',
      targetType: 'web',
    });
    expect(seo.carrier).toBe('web-seo-ssr');
    expect(seo.existingConstraints).toContain('existing-repo');

    const rag = extractRequirementProfile({
      requirement: '企业内部 RAG 知识库问答与向量检索平台',
      targetType: 'web',
    });
    expect(rag.workload).toBe('ai-data');
    expect(rag.dataShape).toBe('vector-ai');

    const wallet = extractRequirementProfile({
      requirement: '非托管冷钱包 App，端侧保存助记词和本地私钥',
      targetType: 'mobile',
    });
    expect(wallet.securityLevel).toBe('non-custodial-keys');
    expect(wallet.hardwareCapability).toBe('native-hardware-tee');
  });

  it('distinguishes centralized finance mobile vs non-custodial Rust-core wallet mobile', () => {
    const cex = resolveFrameworkPlan({
      requirement: '中心化证券交易平台 App',
      targetType: 'mobile',
    });
    expect(cex.frontend.id).toBe('flutter-mobile');
    expect(cex.mobileSecurity?.tier).toBe('centralized-finance');
    expect(cex.mobileSecurity?.needsRustCore).toBe(false);
    expect(cex.promptBlock).toContain('needsRustCore=false');

    const wallet = resolveFrameworkPlan({
      requirement: '非托管加密钱包 App，助记词与端侧私钥离线签名',
      targetType: 'mobile',
    });
    expect(wallet.frontend.id).toBe('flutter-mobile');
    expect(wallet.mobileSecurity?.tier).toBe('non-custodial-rust-core');
    expect(wallet.mobileSecurity?.needsRustCore).toBe(true);
    expect(wallet.charterBlock).toContain('Rust');
  });

  it('routes ToB admin to enterprise UI libraries and ToC to headless shadcn stacks', () => {
    const vueTob = resolveFrameworkPlan({
      requirement: '用 Vue 3 构建企业 ERP 管理后台与复杂表格',
      targetType: 'web',
    });
    expect(vueTob.uiLibrary.id).toBe('naive-ui');

    const vueToc = resolveFrameworkPlan({
      requirement: '用 Vue 3 做一个个人记账工具',
      targetType: 'web',
    });
    expect(vueToc.uiLibrary.id).toBe('shadcn-vue');

    const reactTob = resolveFrameworkPlan({
      requirement: '用 React 构建 CRM 运营中后台系统',
      targetType: 'web',
    });
    expect(reactTob.uiLibrary.id).toBe('ant-design');

    const reactToc = resolveFrameworkPlan({
      requirement: '用 React 做一个习惯打卡应用',
      targetType: 'web',
    });
    expect(reactToc.uiLibrary.id).toBe('shadcn-ui');

    const seoSite = resolveFrameworkPlan({
      requirement: '品牌官网，强调 SEO 和极速首屏',
      targetType: 'web',
    });
    expect(seoSite.frontend.id).toBe('astro-islands');
  });

  it('routes AI/RAG workloads to FastAPI + PostgreSQL and heavy media desktop to Electron without warning', () => {
    const aiApp = resolveFrameworkPlan({
      requirement: '构建企业 RAG 知识库向量检索与 AI Agent 服务',
      targetType: 'api',
    });
    expect(aiApp.backend.id).toBe('python-fastapi');
    expect(aiApp.database.id).toBe('postgresql');

    const videoDesktop = resolveFrameworkPlan({
      requirement: '桌面端音视频剪辑工具，集成 FFmpeg 本地转码',
      targetType: 'desktop',
    });
    expect(videoDesktop.frontend.id).toBe('electron-desktop');
    expect(videoDesktop.advisories.some((a) => a.code === 'ELECTRON_HEAVY_FOOTPRINT')).toBe(false);
  });

  it('triggers OUT_OF_WHITELIST_STACK escalation and supports java-springboot + mysql selections', () => {
    const out = resolveFrameworkPlan({
      requirement: '基于 Unity3D 与 Linux kernel module 的专用仿真终端',
      targetType: 'desktop',
    });
    expect(out.outOfWhitelistTopics.length).toBeGreaterThanOrEqual(1);
    expect(out.advisories.some((a) => a.code === 'OUT_OF_WHITELIST_STACK')).toBe(true);

    const enterprise = resolveFrameworkPlan({
      requirement: '银行级清算中台，使用 Spring Boot 和 MySQL',
      targetType: 'api',
    });
    expect(enterprise.backend.id).toBe('java-springboot');
    expect(enterprise.database.id).toBe('mysql');
    expect(enterprise.backend.securityTier).toBe('S');
    expect(enterprise.database.performanceTier).toBe('S');
  });

  it('detectMixedUiLibraries blocks mutually exclusive UI libraries on greenfield and warns on brownfield', () => {
    const ws = makeTmpDir();
    try {
      fs.writeFileSync(
        path.join(ws, 'package.json'),
        JSON.stringify({ name: 'bad-ui', dependencies: { antd: '^5.0.0', '@mui/material': '^6.0.0' } }),
        'utf8'
      );
      const gf = detectMixedUiLibraries(ws, false);
      expect(gf).toHaveLength(1);
      expect(gf[0]?.rule).toBe('MIXED_UI_LIBRARIES');
      expect(gf[0]?.severity).toBe('blocker');

      const bf = detectMixedUiLibraries(ws, true);
      expect(bf[0]?.severity).toBe('warning');

      fs.writeFileSync(
        path.join(ws, 'package.json'),
        JSON.stringify({ name: 'clean-ui', dependencies: { 'naive-ui': '^2.40.0' } }),
        'utf8'
      );
      expect(detectMixedUiLibraries(ws, false)).toEqual([]);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
