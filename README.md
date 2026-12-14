<div align="center">

# ForgeFlow

**Self-Hosted Autonomous SDLC Platform — From Requirement & Anti-Slop Figma Design to Tamper-Proof Verification & Day-2 Auto-Rollback**

[![CI](https://github.com/briefness/forgeflow/actions/workflows/ci.yml/badge.svg)](https://github.com/briefness/forgeflow/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5%20(Zero%20Backend%20NPM%20Deps)-339933)](./package.json)
[![Tests](https://img.shields.io/badge/E2E%20%26%20Security%20Tests-93%20Passing-10b981)](./tests)
[![Docker](https://img.shields.io/badge/Deploy-Single%20Docker%20Compose-2496ed)](./docker-compose.cloud.yml)

**English** · **[简体中文](./README.zh-CN.md)**

</div>

---

**ForgeFlow** orchestrates the full software lifecycle (**S1 PRD → S2 Architecture & Creative UI → S3 SHA-256 Locked Tests → S4 6-Layer Self-Healing Build → S5 Real Chrome CDP / DAST / Chaos Verification → S6 Canary Deploy & Day-2 Incident Ops**) on a single machine or team cloud server — built purely on **native Node.js 22 (`node:sqlite` WAL) + Vue 3** with **zero backend npm runtime dependencies**.

![ForgeFlow Live Console — S1–S6 Pipeline, Interactive UI Prototype & 1-Click Figma Export](./docs/assets/forgeflow-hero-gate1.png)

---

## Why ForgeFlow?

Most AI coding agents stop at generating code snippets and trust the LLM when it says *"all tests pass."* ForgeFlow is built for **verifiable engineering delivery**:

| Real-World Pain Point | Typical Vibe Coding / Generic Agents | How ForgeFlow Solves It |
| :--- | :--- | :--- |
| **AI deletes or weakens tests** to fake a green build | Silently passes broken business logic | **SHA-256 Cryptographic Test Lock** auto-restores tampered test files from Git + **Stryker-style Mutation Testing** catches hollow assertions |
| **Generic purple-gradient "AI Slop" UI** that designers cannot edit | Static HTML/CSS locked away from design tools | **Dedicated Creative Art Director + Anti-Slop Guardrails** + **Built-in Shadcn/Lucide UI & 120fps Motion Kits** + **Bidirectional Design Studio** (export/edit/re-import HTML, Figma SVG & W3C Variables anytime) + **S5 Pixel-Level Design Fidelity Gate** |
| **Locked into one rigid framework or hand-rolled UI** | One-size-fits-all template with monolithic files | **4-Dimension Dynamic Stack Picker** (Frontend `Vanilla/Vue 3/React/Next/Astro/SvelteKit/Expo`, UI Library `Built-in UI Kit/shadcn/ui/shadcn-vue/Magic/Element Plus/Naive UI/Ant Design/DaisyUI/None`, Backend `Static Mock/Node Native/Hono/Fastify/Express/NestJS/FastAPI/Go`, DB) + **Ports & Adapters Modular Architecture Charter** |
| **Legacy (Brownfield) repos** get restyled or broken | Overwrites existing UI frameworks & fails on old tech debt | **Auto `preserve-existing` Style Detection**, **Diff-Only Quality/Security Gates**, native `Node/Python/Go/Rust/Java` command discovery & **GitHub PR delivery** |
| **Infinite repair loops** burn $50 in tokens or run `DROP TABLE` | Loops on the same stack trace or wipes production data | **6-Layer Anti-Loop Engine** (fingerprint dedup, Git state oscillation, blast-radius cap) + **Pre-Migration `GATE_DESTRUCTIVE_SQL` Human Guard** + hard USD budget cap |
| **"Works in mocked tests," crashes in real browsers** | No real browser, network fault, or security check | **Zero-dep Headless Chrome CDP** (Desktop + Mobile screenshots), **Multimodal VLM Visual QA**, live **DAST** (SQLi/XSS/Traversal), **Chaos TCP faults** & **30-concurrency P95 baseline** |
| **3 AM production outage** after deployment | Manual firefighting | **Synthetic Production Watchdog** → **1-Click Git Tag Rollback** → **Sentry / Alertmanager Webhook Intake** → **AI Auto-Hotfix** with locked regression test |

---

## 30-Second Quickstart (Zero API Key Required to Try)

ForgeFlow ships with a `$0` deterministic **`builtin-sandbox`** runner out of the box so you can experience the entire **S1–S6 pipeline, interactive UI prototype, 1-click Figma export, real Chrome CDP verification, and Day-2 rollback** in 30 seconds before connecting your own LLM keys (`OpenAI`, `Anthropic`, `Gemini`) or local `claude` / `codex` CLIs.

### Option A: Local Setup (macOS / Linux / Windows WSL2)

> Requires **Node.js >= 22.5** (uses built-in `node:sqlite`) and **pnpm >= 10** (`corepack enable`).

```bash
git clone https://github.com/briefness/forgeflow.git
cd forgeflow
pnpm install

# Development mode (API Server on :4318 + Vite Web Console on :5178)
pnpm dev

# Or build & serve unified production console on http://127.0.0.1:4318
pnpm build && pnpm start
```

### Option B: 1-Line Cloud & Team Docker Deployment

The official [Dockerfile](./Dockerfile) bundles `git`, `chromium` (with CJK fonts), `openssh-client`, `docker-cli`, and `android-tools (adb)` for turnkey web & mobile verification:

```bash
# Team RBAC mode (register the initial Admin account on first visit at http://localhost:4318)
FORGEFLOW_HOST_DATA_DIR=$(pwd)/data docker compose -f docker-compose.cloud.yml up -d --build

# Optional: spin up open-source ReDroid cloud Android container alongside ForgeFlow
FORGEFLOW_HOST_DATA_DIR=$(pwd)/data docker compose -f docker-compose.cloud.yml --profile mobile-redroid up -d --build
```

---

## End-to-End Lifecycle Architecture

```mermaid
flowchart LR
  S1["S1 PRD & Stack Profile"] --> G0{"Gate 0: PRD Scope (Opt)"}
  G0 -->|Approve| S2["S2 Schema & Creative UI Director"]
  G0 -->|Revise| S1
  S2 --> G1{"Gate 1: Schema, Prototype & Figma Export"}
  G1 -->|Approve| S3["S3 Slices & SHA-256 Test Lock"]
  G1 -->|Revise| S2
  S3 --> G1B{"Gate 1.5: Locked Tests (Opt)"}
  G1B -->|Approve| S4["S4 Code, SQL Guard & 6-Layer Self-Heal"]
  G1B -->|Revise| S3
  S4 --> S5["S5 4D Verification (Chrome CDP / VLM / DAST / Chaos / P95)"]
  S5 --> G2{"Gate 2: Live Preview & Release Sign-Off"}
  G2 -->|Release| S6["S6 Canary Deploy & Release Git Tag"]
  S6 --> WD["Day-2 Watchdog / Sentry & Alertmanager"]
  WD -->|Outage| RB["Instant Rollback to Healthy Tag"]
  RB --> HF["AI Auto-Hotfix + Locked Regression Test"]
```

---

## Signature Capabilities

### 1. Bespoke Anti-Slop UI Design & 1-Click Figma Handoff (`src/core/design-system.ts`)

- **Creative Art Director + VLM Self-Critique**: When paired with a generative LLM runner, Stage S2 separates system architecture from a dedicated `creative-director` pass that derives domain metaphors, authors `DESIGN.md`, physical single-source `.pipeline/design-tokens.css`, and an interactive `.pipeline/design-prototype.html`, then renders it in headless Chrome for VLM aesthetic critique and polish.
- **1-Click Editable Figma Vector Artboards & Variables**: Every UI specification automatically generates pure-vector multi-artboard `.pipeline/design-figma.svg` (**Design System & WCAG Swatches + Desktop `1440×900` + Mobile `390×844`**, zero `<foreignObject>`) and **W3C DTCG** `.pipeline/design-tokens.figma.json`. Click **Copy to Figma (`⌘V`)** in Gate 1 and paste straight onto any Figma canvas as native editable frames, shapes, and text layers.
- **Bidirectional Design Studio (Export → Edit → Re-Import Anytime) & 1:1 Visual Fidelity**: Export and re-import edited HTML prototypes (`.html`), Figma layered vector artboards (`.svg` / Copy as SVG), W3C Variables / CSS tokens (`.json` / `.css`), and up to 4 reference images (`exact-mockup` vs `style-moodboard`) at any stage; Stage S3 promotes the approved prototype 1:1 into `public/` and Stage S5 verifies visual & DOM parity against the approved design draft. Existing repositories imported via `repoUrl` automatically enter `preserve-existing` mode so ForgeFlow never overwrites legacy styles.

![ForgeFlow Generated 3-Artboard Editable Figma Vector Output](./docs/assets/figma-artboards-preview.svg)

### 2. Human-in-the-Loop Checkpoints Without Approval Fatigue

- **Routine Checkpoints (Configurable per project, 1-click unattended toggle)**:
  - **Gate 0 (`GATE_0_PRD`, optional)**: Confirm PRD scope & stack before spending architecture/UI tokens.
  - **Gate 1 (`GATE_1_SPEC`, default ON)**: Review PRD + DB DDL excerpts + sandboxed interactive UI prototype + Figma export in one view, with targeted revision chips.
  - **Gate 1.5 (`GATE_1B_TESTS`, optional)**: Inspect vertical task slices, business acceptance playbooks, and SHA-256 locked test files before S4 coding begins.
  - **Gate 2 (`GATE_2_RELEASE`, default ON)**: Pre-release cockpit summarizing 4D runtime score, AC coverage, adversarial code review, self-heal rounds, and a **1-click Ephemeral Live Preview (`/preview/:runId/`)**.
- **Smart Risk Interceptors (Always active, even in unattended mode)**:
  - **`GATE_DESTRUCTIVE_SQL`**: Intercepts `DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, and unbounded `DELETE` *before* `migrate` touches the database (requires `admin` authorization in Team RBAC mode or rewinds S4 to rewrite safely).
  - **`GATE_LOOP_GUARD` & `GATE_CIRCUIT_BREAKER`**: Halts no-op patches, duplicate error fingerprints, A↔B Git state oscillation, blast-radius spikes, and test-lock tampering.
  - **`GATE_BUDGET_EXCEEDED` & `GATE_FREEZE_WINDOW`**: Enforces USD cost ceilings and production freeze windows (with automatic break-glass bypass for P0 emergency hotfixes).

### 3. 4-Dimensional Real Runtime Verification & Mobile 7-Target Farm (`S5`)

- **Locked Business Acceptance Playbooks**: S3 locks `.pipeline/acceptance-scenarios.json` via SHA-256; S5 drives real headless Chrome CDP and HTTP assertions across `goto`, `fill`, `click`, `reload` persistence checks, and state transitions, archiving failure forensics and PNG screenshots.
- **Security DAST, Chaos & Performance**: Spawns an isolated server instance to run SQLi/XSS/path-traversal/malformed-payload DAST, Slow-3G chunked streaming, concurrent TCP reset storms, 30-concurrency P95 latency baselines, **Argos-style pixel regression diffing**, and **GoReplay-style read-only shadow traffic replay**.
- **Independent Adversarial Code Reviewer**: Audits `git diff` in an isolated read-only context, blocking critical vulnerabilities and looping back to S4 automatically.
- **7 Mobile Verification Targets**: `auto`, `local-usb` (ADB / iOS Simulator + Maestro), `remote-adb` (GADS/Sonic/STF), `appium-farm`, `cloud-farm` (BrowserStack/Firebase/Maestro Cloud), `redroid-docker`, and `contract-only`.

### 4. Team RBAC, Encrypted Vault, Canary Rollouts & Day-2 Ops (`S6+`)

- **Team Security**: `admin` / `developer` / `viewer` RBAC, `HttpOnly` sessions, `ff_pat_*` Personal API Tokens, login rate limiting (`429`), payload caps (`413`), and **AES-256-GCM** encrypted per-project secret storage (`FORGEFLOW_MASTER_KEY`).
- **Multi-Target Deploy & Canary**: `local-sandbox`, `webhook-cd` (HMAC-SHA256 signed + 10% → 100% canary rollout), `ssh-docker`, `docker-local`, and `eas-build`, plus OpenFeature-style instant kill-switch flags (`FF_FLAG_*`) and Feishu/Slack ChatOps (`/build`, `/status`, `/approve`, `/rollback`).
- **Cross-Iteration Immunity Memory**: Automatically distills past production incidents and gate review rejections into `.pipeline/lessons-learned.md` (with secret redaction and prompt-injection filtering) so future iterations never repeat the same mistake.

---

## Connecting Real AI Runners (Live Web UI Config, Cloud APIs & Zero-Key Local Ollama)

You can configure LLM providers **directly inside the Web Console (`AI 模型与本地 Ollama`) with zero server restart** (encrypted at rest in SQLite), or via [`.env`](./.env.example):

- **1-Click Cloud APIs (Real-Time SSE Token Streaming)**: **OpenAI**, **DeepSeek**, **OpenRouter**, **SiliconFlow**, **Anthropic Claude**, and **Google Gemini** — live token streaming directly into the console terminal so long generations never look frozen.
- **Zero-Key Local Models (`Ollama` / `vLLM` / `LM Studio`)**: Auto-discovers installed local models via `/api/tags` (e.g., `qwen2.5-coder:14b`, `deepseek-coder-v2`) at `$0` token cost.
- **Local CLI Agents**: Auto-detects **`claude`** (Claude Code), **`codex`** (OpenAI Codex CLI), and **`gemini`** (Google Gemini CLI) on the host.

All generative runners use **Aider-style `SEARCH/REPLACE` surgical blocks**, **structured Repo Map symbol indexing**, and automatic `AGENTS.md` / `CLAUDE.md` discovery with exponential backoff on `429`/`5xx`.

---

## Verification & Development

```bash
pnpm typecheck   # Strict TypeScript check across server & Vue 3 web client
pnpm test        # 63 E2E tests (anti-loop, creative design & Figma export, live LLM/Ollama SSE, gates, Chrome CDP, DAST, RBAC, Day-2 ops)
pnpm build       # Production Vite bundle + server compile + typecheck
```

## Contributing & Security

We welcome contributions! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) and our [Code of Conduct](./CODE_OF_CONDUCT.md). For security vulnerabilities, see [SECURITY.md](./SECURITY.md).

## License & Commercial Licensing

ForgeFlow is dual-licensed under the **[GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE)** and a separate **Commercial License** (Copyright © 2026 `briefness`):

- **Open Source & Personal Learning (`AGPL-3.0`)**: Free to use, study, and modify under the terms of [AGPL-3.0](./LICENSE). As a strong copyleft license, any modification, derivative work, or network/SaaS deployment of modified code **must** retain original copyright notices and disclose its full source code under AGPL-3.0.
- **Commercial License (Closed-Source / Enterprise / SaaS)**: If your company or organization wishes to embed ForgeFlow into a proprietary product, deploy customized versions commercially without AGPL-3.0 source-disclosure obligations, or remove/customize branding, please contact the author for a separate written **Commercial License**:
  - GitHub: [@briefness](https://github.com/briefness)
  - Inquiries: Open a commercial licensing inquiry via [GitHub Issues](https://github.com/briefness/forgeflow/issues) or contact the author directly.
