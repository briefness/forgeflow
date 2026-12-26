# Contributing to ForgeFlow

Thank you for your interest in contributing to **ForgeFlow**! We welcome bug fixes, new stack profiles, runner integrations, verification enhancements, and documentation improvements.

## Architecture Principles

Before opening a Pull Request, please keep our core engineering principles in mind:

1. **Lean, Minimal Dependencies**: ForgeFlow's backend runs on native **Node.js 22+** (`node:sqlite` WAL, `node:http`, `node:crypto`) paired with a minimal curated runtime (`hono`, `zod`, `playwright-core`, `pixelmatch`, `pngjs`), and the frontend runs on **Vue 3 + Tailwind CSS v4**. Do not introduce new `npm` runtime dependencies when standard library or native Web Platform APIs solve the problem cleanly.
2. **Root-Cause Engineering**: Fix bugs at their source rather than masking them with fragile retries or arbitrary `setTimeout` workarounds.
3. **Security & Isolation First**:
   - All subprocesses must use sanitized environments (`buildSafeSubprocessEnv`).
   - All workspace file reads/writes must stay inside the project workspace boundary (`isRealPathInsideRoot`).
   - Any preview iframe or user-authored artifact must enforce strict CSP and sandbox isolation.
4. **Test-Locked Reliability**: Every new feature or bug fix should include deterministic automated tests under `tests/`.

## Local Development Setup

### Prerequisites

- **Node.js** `>= 22.5.0` (uses built-in `node:sqlite`)
- **pnpm** `>= 10` (`corepack enable`)
- **Git** `>= 2.30`
- *(Optional)* Google Chrome / Chromium for live headless CDP browser verification & Visual QA
- *(Optional)* Docker for container-isolated sandbox execution

### Commands

```bash
# 1. Install dependencies
pnpm install

# 2. Start API server (:4318) + Vite Web UI (:5178) with hot reload
pnpm dev

# 3. Run strict TypeScript checks (both server and web)
pnpm typecheck

# 4. Run full E2E, security, anti-loop, and design workflow test suite
pnpm test

# 5. Build production bundle (Web + Server + Typecheck)
pnpm build

# 6. (macOS only) Package standalone native macOS desktop app + Dynamic Island
pnpm desktop:bundle
```

## Where to Contribute

- **5-Dimension Dynamic Stack & Terminal Profiles** (`src/core/profiles/`): Add scaffolding, typography rules, and verification contracts for additional Web, Mini-Program, Mobile App, Desktop, or API stacks.
- **LLM / CLI Runners & Multi-Turn Tool Loop** (`src/core/runners/`): Improve prompt contracts, role write-scope guards, sliding-window token compaction, domestic/global API presets, local model adapters (Ollama / vLLM), or patch precision.
- **Design System & 1:1 Figma Bridge** (`src/core/design-system.ts`, `src/core/design/`, `figma-plugin/`): Enhance anti-slop rules, interaction topologies, `.figma-scene.json` fidelity, 3D stage kits, and vector SVG / W3C DTCG tokens.
- **3-Pillar Verification, QA Arbitration & Security Packs** (`src/core/runtime-verifier.ts`, `src/core/orchestration/`, `src/core/qa/`, `src/core/visual-qa.ts`): Expand real-env scoring, pre-lock deadlock detection, anti-cheat QA test arbitration, DAST, anti-reverse-engineering gates, data-tier hardening, and virtual device checks.
- **Native macOS Desktop & Dynamic Island** (`macos/ForgeFlowDesktop/`, `scripts/build-macos-app.sh`, `scripts/desktop-update-sign.mjs`): Improve notch-aware Dynamic Island UX, bilingual AppKit menus, and Ed25519-signed OTA update flows.
- **Bilingual Console i18n & Live Activity Parser** (`web/src/i18n/`, `web/src/lib/log-parser.ts`): Keep Chinese (`zh`) and English (`en`) dictionaries, catalog mappings, structured log cards, and zero-CJK guards in sync.

## Pull Request Checklist

- [ ] `pnpm build` passes with zero errors.
- [ ] `pnpm test` passes across all test suites (including `tests/i18n-bilingual.test.ts`).
- [ ] Commit messages follow Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`).
- [ ] Both `README.md` and `README.zh-CN.md` (and `web/src/i18n/` for UI text) are updated when user-facing behavior or APIs change.

## Licensing of Contributions (Dual-License Agreement)

ForgeFlow is dual-licensed under **PolyForm Noncommercial License 1.0.0** and a separate **Commercial License**. By submitting a Pull Request, patch, or other contribution to this repository, you agree that:

1. Your contribution is your original work (or you have the legal right to submit it).
2. You grant the copyright holder (`briefness`) a perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to use, modify, distribute, and **sublicense your contribution under both PolyForm Noncommercial 1.0.0 and any commercial/proprietary license terms** offered for ForgeFlow.

## Reporting Security Issues

Please **do not** report security vulnerabilities in public GitHub issues. Follow the responsible disclosure process in [SECURITY.md](./SECURITY.md).
