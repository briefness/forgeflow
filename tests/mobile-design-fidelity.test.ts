import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractPrototypeDesignSystemFromStrings,
  promoteDesignPrototypeToExpoRn,
  promoteDesignPrototypeToMiniProgram,
} from '../src/core/design/mobile-prototype-promotion.js';
import { extractApprovedPrototypeContract } from '../src/core/design/prototype-sandbox.js';
import { LivePreviewManager } from '../src/core/preview-manager.js';
import { mobileExpoProfile } from '../src/core/profiles/mobile-expo.js';
import { runSupplyChainScaAudit } from '../src/core/qa/ast-and-sca-audit.js';
import { auditPrototypeToProductionParity } from '../src/core/qa/pixel-parity.js';
import { compileExpoRnWorkspaceToHtml } from '../src/core/qa/rn-web-compiler.js';

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

const SAMPLE_PROTO = `<!doctype html>
<html>
<head>
  <style>
    :root { --ff-color-bg: #07130f; --ff-color-surface: #0c1b15; --ff-color-primary: #91e7c2; --ff-color-accent: #d9ba7c; --ff-color-text: #eef4ef; }
  </style>
</head>
<body>
  <svg width="0" height="0">
    <symbol id="i-market" viewBox="0 0 24 24"><path d="M4 19V9"/></symbol>
    <symbol id="i-orders" viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="2"/></symbol>
    <symbol id="i-wallet" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></symbol>
  </svg>
  <div class="equity-card"><svg class="market-spark"><polyline points="0,10 20,2"/></svg></div>
  <nav class="tabbar">
    <button data-tab="markets"><svg><use href="#i-market"/></svg>行情</button>
    <button data-tab="orders"><svg><use href="#i-orders"/></svg>订单</button>
    <button data-tab="assets"><svg><use href="#i-wallet"/></svg>资产</button>
  </nav>
</body>
</html>`;

describe('mobile deterministic prototype promotion & fidelity gates', () => {
  it('extracts tokens, tabs, and SVG symbols and compiles them to Expo RN & Mini-Program', () => {
    const ds = extractPrototypeDesignSystemFromStrings(SAMPLE_PROTO);
    expect(ds.colors.bg).toBe('#07130f');
    expect(ds.colors.primary).toBe('#91e7c2');
    expect(ds.symbols).toHaveLength(3);
    expect(ds.tabs.map((t) => t.label)).toEqual(['行情', '订单', '资产']);
    expect(ds.hasSparklines).toBe(true);
    expect(ds.hasEquityCard).toBe(true);

    const rnWs = makeTmp('ff-rn-promo-');
    fs.mkdirSync(path.join(rnWs, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(rnWs, 'app'), { recursive: true });
    fs.writeFileSync(path.join(rnWs, '.pipeline/design-prototype.html'), SAMPLE_PROTO, 'utf8');
    fs.writeFileSync(path.join(rnWs, 'app/App.tsx'), "export default function App(){ return '#0f172a #38bdf8'; }", 'utf8');
    const rnRes = promoteDesignPrototypeToExpoRn(rnWs, { overwriteAppEntry: true });
    expect(rnRes.promoted).toBe(true);
    expect(rnRes.symbolCount).toBe(3);
    expect(fs.readFileSync(path.join(rnWs, 'app/src/design/tokens.ts'), 'utf8')).toContain('#07130f');
    expect(fs.readFileSync(path.join(rnWs, 'app/src/design/PrototypeIcons.tsx'), 'utf8')).toContain('PrototypeSparkline');
    expect(fs.readFileSync(path.join(rnWs, 'app/App.tsx'), 'utf8')).not.toContain('#0f172a');

    const mpWs = makeTmp('ff-mp-promo-');
    fs.mkdirSync(path.join(mpWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(mpWs, '.pipeline/design-prototype.html'), SAMPLE_PROTO, 'utf8');
    fs.writeFileSync(path.join(mpWs, 'app.wxss'), '/* base */\n', 'utf8');
    const mpRes = promoteDesignPrototypeToMiniProgram(mpWs);
    expect(mpRes.promoted).toBe(true);
    expect(fs.readFileSync(path.join(mpWs, 'styles/design-tokens.wxss'), 'utf8')).toContain('#91e7c2');
    expect(fs.readFileSync(path.join(mpWs, 'app.wxss'), 'utf8')).toContain('@import "./styles/design-tokens.wxss";');

    const rnContract = extractApprovedPrototypeContract(SAMPLE_PROTO, { terminalFormFactor: 'mobile-cross' });
    expect(rnContract).toContain('REACT NATIVE 1:1 PROTOTYPE FIDELITY CONTRACT');
    expect(rnContract).toContain('PrototypeIcons.tsx');
    expect(rnContract).not.toContain('.nav-toggle');
  });

  it('lowers lineHeight, borders, input reset, fontVariant, and transform cleanly in RN-Web compiler', () => {
    const ws = makeTmp('ff-rn-css-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'app'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.pipeline/design-tokens.css'), ':root { --ff-color-bg: #07130f; --ff-color-text: #eef4ef; }', 'utf8');
    fs.writeFileSync(path.join(ws, 'app/App.tsx'), 'import React from "react"; export default function App(){ return null; }', 'utf8');
    const html = compileExpoRnWorkspaceToHtml(ws, { projectName: 'Test', injectTwinScript: false });
    expect(html).toContain('background: #07130f');
    expect(html).toContain('lineHeight:1');
    expect(html).toContain('borderTopWidth:1');
    expect(html).toContain('letterSpacing:1');
    expect(html).toContain('fontVariantNumeric = \'tabular-nums\'');
    expect(html).toContain('#rn-root input, #rn-root textarea { margin: 0; border: 0; outline: none;');
    expect(html).not.toContain("el.type = 'button'; el.style.cursor = 'pointer'; el.style.border = '0';");
    expect(html).toContain("borderTopWidth:'borderTopStyle'");
    expect(html).toContain("el.style[bsKey] = 'solid'");
    expect(html).toContain('Use: mkSvg(\'use\')');
  });

  it('returns Access-Control-Allow-Origin: null for sandboxed OPTIONS & 404 preview requests', () => {
    const pm = new LivePreviewManager();
    const makeMockRes = () => {
      const state = { status: 0, headers: {} as Record<string, string>, body: '' };
      const res = {
        writeHead(s: number, h: Record<string, string>) {
          state.status = s;
          for (const [k, v] of Object.entries(h)) state.headers[k.toLowerCase()] = String(v);
        },
        end(chunk?: string) { if (chunk) state.body += chunk; },
      } as unknown as http.ServerResponse;
      return { res, state };
    };

    const opt = makeMockRes();
    pm.proxyHttpRequest('missing-run', '/api/markets', {
      method: 'OPTIONS',
      headers: { origin: 'null', 'access-control-request-headers': 'accept, x-ff-preview-key, x-request-id' },
    } as unknown as http.IncomingMessage, opt.res);
    expect(opt.state.status).toBe(204);
    expect(opt.state.headers['access-control-allow-origin']).toBe('null');
    expect(opt.state.headers['access-control-max-age']).toBe('600');
    expect(opt.state.headers['access-control-allow-headers']).toContain('x-ff-preview-key');

    const miss = makeMockRes();
    pm.proxyHttpRequest('missing-run', '/api/markets', {
      method: 'GET',
      headers: { origin: 'null' },
    } as unknown as http.IncomingMessage, miss.res);
    expect(miss.state.status).toBe(404);
    expect(miss.state.headers['access-control-allow-origin']).toBe('null');
  });

  it('fails mobile parity gate on degraded 0-SVG / wrong-palette RN app and passes faithful app', () => {
    const badWs = makeTmp('ff-parity-bad-');
    fs.mkdirSync(path.join(badWs, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(badWs, 'app'), { recursive: true });
    fs.writeFileSync(path.join(badWs, '.pipeline/design-prototype.html'), SAMPLE_PROTO, 'utf8');
    fs.writeFileSync(path.join(badWs, '.pipeline/design-spec.json'), JSON.stringify({ authoredBy: 'ai-art-director', mode: 'generate' }), 'utf8');
    fs.writeFileSync(path.join(badWs, 'app/App.tsx'), "export default function App(){ return '#0f172a 行情'; }", 'utf8');
    const badFindings = auditPrototypeToProductionParity(badWs, { forceCheck: true });
    expect(badFindings.some((f) => f.severity === 'critical' && f.title.includes('配色'))).toBe(true);
    expect(badFindings.some((f) => f.severity === 'critical' && f.title.includes('矢量图标'))).toBe(true);
    expect(badFindings.some((f) => f.severity === 'critical' && f.title.includes('Sparkline'))).toBe(true);

    const goodWs = makeTmp('ff-parity-good-');
    fs.mkdirSync(path.join(goodWs, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(goodWs, 'app'), { recursive: true });
    fs.writeFileSync(path.join(goodWs, '.pipeline/design-prototype.html'), SAMPLE_PROTO, 'utf8');
    fs.writeFileSync(path.join(goodWs, '.pipeline/design-spec.json'), JSON.stringify({ authoredBy: 'ai-art-director', mode: 'generate' }), 'utf8');
    promoteDesignPrototypeToExpoRn(goodWs);
    fs.writeFileSync(
      path.join(goodWs, 'app/App.tsx'),
      "import { PrototypeIcon, PrototypeSparkline } from './src/design/PrototypeIcons';\nexport default function App(){ return <><PrototypeIcon name='i-market'/><PrototypeSparkline/>行情 订单 资产</>; }",
      'utf8'
    );
    const goodFindings = auditPrototypeToProductionParity(goodWs, { forceCheck: true });
    expect(goodFindings.filter((f) => f.severity === 'critical')).toHaveLength(0);
  });

  it('extracts light-mode ink/muted/line/up/down aliases and passes SCA on mobileExpoProfile scaffold', () => {
    const lightTokens = `:root {
      --ff-color-bg: #eef1f6;
      --ff-color-surface: #ffffff;
      --ff-color-ink: #0d1220;
      --ff-color-muted: #6b7488;
      --ff-color-line: rgba(16, 24, 44, 0.09);
      --ff-color-primary: #3b46c8;
      --ff-color-on-primary: #ffffff;
      --ff-color-up: #0a9d6c;
      --ff-color-down: #d6455c;
    }`;
    const ds = extractPrototypeDesignSystemFromStrings('<!doctype html><html><body></body></html>', lightTokens);
    expect(ds.colors.bg).toBe('#eef1f6');
    expect(ds.colors.text).toBe('#0d1220');
    expect(ds.colors.textMuted).toBe('#6b7488');
    expect(ds.colors.border).toBe('rgba(16, 24, 44, 0.09)');
    expect(ds.colors.primary).toBe('#3b46c8');
    expect(ds.colors.onPrimary).toBe('#ffffff');
    expect(ds.colors.positive).toBe('#0a9d6c');
    expect(ds.colors.negative).toBe('#d6455c');

    // Without explicit --ff-color-ink/--ff-color-on-primary, polarity-safe fallbacks kick in for light bg
    const lightMinimal = extractPrototypeDesignSystemFromStrings(
      '<!doctype html><html><body></body></html>',
      ':root { --ff-color-bg: #f5f2ec; --ff-color-primary: #d8efe3; }'
    );
    expect(lightMinimal.colors.text).toBe('#0d1220');
    expect(lightMinimal.colors.onPrimary).toBe('#090d16');

    const expoWs = makeTmp('ff-expo-sca-');
    const files = mobileExpoProfile.scaffold(expoWs, {
      projectName: 'CrystalEx',
      slug: 'crystalex',
      requirement: '移动端交易 App',
    });
    expect(files).toContain('app/package.json');
    expect(files).toContain('app/package-lock.json');
    expect(runSupplyChainScaAudit(expoWs).passed).toBe(true);
  });
});
