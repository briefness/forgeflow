# Contributing to ForgeFlow

Thank you for your interest in contributing to **ForgeFlow**! We welcome bug fixes, new stack profiles, runner integrations, verification enhancements, and documentation improvements.

## Architecture Principles

Before opening a Pull Request, please keep our core engineering principles in mind:

1. **Zero Unnecessary Dependencies**: ForgeFlow's backend runs on native **Node.js 22+** (`node:sqlite`, `node:http`, `node:crypto`, direct Chrome CDP WebSocket) and the frontend runs on **Vue 3 + Tailwind CSS v4**. Do not introduce new `npm` runtime dependencies when standard library or native Web Platform APIs solve the problem cleanly.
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

# 5. Build production bundle
pnpm build
```

## Where to Contribute

- **New Stack Profiles** (`src/core/profiles/`): Add scaffolding and verification contracts for additional frameworks (e.g., Go Gin, FastAPI, Rust Axum, Next.js).
- **LLM / CLI Runners** (`src/core/runners/`): Improve prompt contracts, local model adapters (Ollama / vLLM), or patch precision.
- **Design System & Figma Exporters** (`src/core/design-system.ts`): Enhance anti-slop rules, interaction topologies, and vector SVG / W3C DTCG token fidelity.
- **Runtime Verification** (`src/core/runtime-verifier.ts`, `src/core/visual-qa.ts`): Expand DAST checks, chaos fault injection, and accessibility audits.

## Pull Request Checklist

- [ ] `pnpm build` passes with zero warnings or errors.
- [ ] `pnpm test` passes across all test suites.
- [ ] Commit messages follow Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`).
- [ ] Documentation (`README.md` and `README.zh-CN.md`) is updated if user-facing behavior or APIs changed.

## Licensing of Contributions (Dual-License Agreement)

ForgeFlow is dual-licensed under **AGPL-3.0** and a separate **Commercial License**. By submitting a Pull Request, patch, or other contribution to this repository, you agree that:

1. Your contribution is your original work (or you have the legal right to submit it).
2. You grant the copyright holder (`briefness`) a perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to use, modify, distribute, and **sublicense your contribution under both AGPL-3.0 and any commercial/proprietary license terms** offered for ForgeFlow.

## Reporting Security Issues

Please **do not** report security vulnerabilities in public GitHub issues. Follow the responsible disclosure process in [SECURITY.md](./SECURITY.md).
