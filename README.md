<div align="center">

# ForgeFlow

**Self-Hosted Autonomous SDLC Platform — From Anti-Slop 1:1 Figma Design & Virtual Device QA to Tamper-Proof Security & Day-2 Auto-Rollback**

[![CI](https://github.com/briefness/forgeflow/actions/workflows/ci.yml/badge.svg)](https://github.com/briefness/forgeflow/actions/workflows/ci.yml)
[![License: PolyForm Noncommercial 1.0.0 + Commercial](https://img.shields.io/badge/License-PolyForm%20Noncommercial%201.0.0%20%2B%20Commercial-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5%20(SQLite%20WAL%20%2B%20Lean%20Runtime)-339933)](./package.json)
[![Tests](https://img.shields.io/badge/Tests-63%20Suites%20%2F%20435%20Passing-10b981)](./tests)
[![macOS](https://img.shields.io/badge/macOS-Native%20App%20%2B%20Dynamic%20Island-111827)](./macos/ForgeFlowDesktop)
[![Docker](https://img.shields.io/badge/Deploy-Single%20Docker%20Compose-2496ed)](./docker-compose.cloud.yml)

**English** · **[简体中文](./README.zh-CN.md)**

</div>

---

**ForgeFlow** orchestrates the full software lifecycle (**S1 PRD → S2 Architecture & Creative UI → S3 SHA-256 Locked Tests → S4 6-Layer Self-Healing Build → S5 3-Pillar Security / Real-Env Perf / Experience Verification → S6 Canary Deploy & Day-2 Auto-Rollback**) on a single machine, as a **native macOS desktop app with a notch-aware Dynamic Island**, or on a team cloud server — built on **native Node.js 22 (`node:sqlite` WAL) + a lean curated runtime (`Hono`, `Zod`, `Playwright Core`, `pixelmatch`) + a bilingual (`中 / EN`) Vue 3 Web Console**.

![ForgeFlow Live Console — S1–S6 Pipeline, Interactive UI Prototype & 1-Click Figma Export](./docs/assets/forgeflow-hero-gate1.png)

---

## Why ForgeFlow?

Most AI coding agents stop at generating code snippets and trust the LLM when it says *"all tests pass."* ForgeFlow is built for **verifiable, hardened engineering delivery**:

| Real-World Pain Point | Typical Vibe Coding / Generic Agents | How ForgeFlow Solves It |
| :--- | :--- | :--- |
| **AI deletes or weakens tests** to fake a green build | Silently passes broken business logic | **SHA-256 Cryptographic Test Lock** + **S3 Pre-Lock AC Coverage & Deadlock Preflight** + **Independent Anti-Cheat QA Test Arbitration** (resolves locked-test vs frozen-spec drift without gutting assertions) + **Stryker-style Mutation Testing** |
| **Generic purple-gradient "AI Slop" UI** that designers cannot edit | Static HTML/CSS locked away from design tools | **Creative Art Director + Verbalized Ideation & Taste Memory + 120fps Motion & 3D Globe/WebGL Kits** + **1:1 Bidirectional Figma Bridge Plugin** + **1:1 Deterministic Prototype Promotion** (`Web`, `Mini-Program WXSS`, `Expo RN` tokens & vector icons) + **S5 Pixel-Level Fidelity Gate** |
| **Locked into one rigid framework or hand-rolled UI** | One-size-fits-all template with monolithic files | **5-Dimension Dynamic Stack Picker** (Frontend Web / Mini-Programs / Mobile App / Desktop / API, CSS Library, UI Kit, Backend, Database) + **Ports & Adapters Modular Architecture Charter** |
| **Generated apps fail real-world attacks & AI reverse-engineering** | Exposed SourceMaps, SQL injection, IDOR, `0.0.0.0` DBs | **Anti-Reverse-Engineering & Anti-Tamper Gates** (SourceMap stripping, obfuscation, signing/anti-replay, anti-debug) + **6-Layer Data-Tier Security** (loopback `127.0.0.1` binding, column encryption & blind index, anti-IDOR, CSP, parameterized SQL, financial idempotency) |
| **Legacy (Brownfield) repos** get restyled or broken | Overwrites existing UI frameworks & fails on old tech debt | **Auto `preserve-existing` Style Detection**, **Diff-Only Quality/Security Gates**, native `Node/Python/Go/Rust/Java` command discovery & **GitHub PR delivery** |
| **Ambiguous prompts lead to wrong architecture** | Guesses silently or asks 10 tedious questions | **Red-Light Requirement Forks + Frozen Contracts**: 0-click smart defaults for minor details, 1–3 fork questions for irreversible architecture choices, and read-only frozen `.pipeline/02-spec.md` & `.pipeline/design-brief.json` |
| **Infinite repair loops** burn $50 in tokens or run `DROP TABLE` | Loops on the same stack trace or wipes production data | **Multi-Turn Tool-Use Coding Agent** (role write-scope guards + sliding-window token compaction + S5 state-hash gate deduplication), **Fast AutoFix**, **L2 Dead-End Reset & Architectural Pivot**, **6-Layer Anti-Loop Engine**, **`GATE_DESTRUCTIVE_SQL` Guard**, and provider-aware per-stage USD budget telemetry |
| **"Works in mocked tests," crashes in browsers or phones** | No real browser, mobile emulator, weak-net, or security check | **Real-Product & Backend Day-1 Iron Rules** (reload persistence, double-submit & API storm guards, Backend 5-Redline Veto, `X-Request-Id`), **3-Pillar Quality Cockpit** (Security Veto + Real-Env 6-Factor Performance + Experience), **Built-in Virtual Device Emulator**, **Headless Playwright Chromium**, **VLM Dual-Gate Visual QA**, **DAST** & **Chaos TCP faults** |
| **3 AM production outage** after deployment | Manual firefighting | **Synthetic Production Watchdog** → **1-Click Git Tag Rollback** → **Sentry / Alertmanager Webhook Intake** → **AI Auto-Hotfix** with locked regression test |

---

## 30-Second Quickstart (Zero API Key Required to Try)

ForgeFlow ships with a `$0` deterministic **`builtin-sandbox`** runner out of the box so you can experience the entire **S1–S6 pipeline, interactive UI prototype, 1:1 Figma export, virtual device & Chrome verification, and Day-2 rollback** in 30 seconds before connecting your own LLM keys or local `claude` / `codex` / `gemini` CLIs.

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

### Option C: Native macOS Desktop App & Dynamic Island (`ForgeFlow.app`)

Build a standalone native Swift/AppKit macOS application (`macos/ForgeFlowDesktop`) featuring a **camera-notch-aware Dynamic Island** (live active-project stage tracking, expandable progress drawer, and 1-click inline Gate approval) plus **Ed25519-signed remote OTA updates**:

```bash
# Package standalone dist/macos/ForgeFlow.app (bundles engine, Web UI, prod node_modules & local Node runtime)
pnpm desktop:bundle
open dist/macos/ForgeFlow.app

# Optional: share the exact SQLite DB & workspaces with your local Web Console ./data directory
FORGEFLOW_DATA_DIR="$PWD/data" dist/macos/ForgeFlow.app/Contents/MacOS/ForgeFlowDesktop >/dev/null 2>&1 &
```

---

## End-to-End Lifecycle Architecture

```mermaid
flowchart LR
  S1["S1 PRD & 5D Stack Profile"] --> G0{"Gate 0: PRD Scope (Opt)"}
  G0 -->|Approve| S2["S2 Schema & Creative UI Director"]
  G0 -->|Revise| S1
  S2 --> G1{"Gate 1: Schema, Prototype & 1:1 Figma Bridge"}
  G1 -->|Approve| S3["S3 Slices & SHA-256 Test Lock"]
  G1 -->|Revise| S2
  S3 --> G1B{"Gate 1.5: Locked Tests (Opt)"}
  G1B -->|Approve| S4["S4 Code, SQL Guard & 6-Layer Self-Heal"]
  G1B -->|Revise| S3
  S4 --> S5["S5 3-Pillar Cockpit (Security Veto / 6-Factor Perf / Experience & Virtual Device)"]
  S5 --> G2{"Gate 2: Multi-Terminal Preview & Release Sign-Off"}
  G2 -->|Release| S6["S6 Canary Deploy & Release Git Tag"]
  S6 --> WD["Day-2 Watchdog / Sentry & Alertmanager"]
  WD -->|Outage| RB["Instant Rollback to Healthy Tag"]
  RB --> HF["AI Auto-Hotfix + Locked Regression Test"]
```

---

## Signature Capabilities

### 1. Bespoke Anti-Slop UI Design & 1:1 Bidirectional Figma Bridge (`src/core/design-system.ts`, [figma-plugin/](./figma-plugin/README.md))

- **Creative Art Director + Multi-Platform Aesthetic Control System**: Stage S2 decouples architecture from a dedicated `creative-director` pass using **Verbalized Ideation Prepass**, **Cross-Domain Taste & Inspiration Memory**, **local bespoke SVG/visual asset generation**, **shared `brandDna` + 4 native `Platform Adapters`** (`Web`, `Desktop`, `Mini-Program`, `Mobile App`), and built-in **120fps Motion & True 3D Globe/WebGL Stage Kits** (`DPR <= 2`, automatic offscreen `0%` GPU hibernation). Approved `.pipeline/design-prototype.html` artifacts are **deterministically promoted 1:1** into production Web (`public/`), Mini-Program (`styles/design-tokens.wxss`), or Expo RN (`app/src/design/tokens.ts` + vector `PrototypeIcons.tsx`) shells so preview and production never drift.
- **1:1 Bidirectional Figma Bridge Plugin (Free Figma Desktop)**: Install the bundled [ForgeFlow 1:1 Figma Bridge Plugin](./figma-plugin/README.md) (`Plugins → Development → Import plugin from manifest...`) to round-trip pixel-accurate `.figma-scene.json` designs between ForgeFlow and Figma — preserving frames, vector SVGs, gradients, shadows, blur/glassmorphism, typography, and W3C Variables in both directions.
- **Multi-Artboard Vector SVG & Bidirectional Design Studio**: Also generates editable `.pipeline/design-figma.svg` (**Design System & WCAG Swatches + Desktop `1440×900` + Mobile `390×844`**) and W3C DTCG `.pipeline/design-tokens.figma.json` for 1-click **Copy to Figma (`⌘V`)**. Export, edit, and re-import `.html` prototypes, `.svg`, `.json`/`.css` tokens, or up to 4 reference images (`exact-mockup` vs `style-moodboard`) anytime. Existing repositories imported via `repoUrl` automatically enter `preserve-existing` mode.

![ForgeFlow Generated 3-Artboard Editable Figma Vector Output](./docs/assets/figma-artboards-preview.svg)

### 2. Dynamic Security- & Performance-First Stack Picker (`src/core/profiles/framework-catalog.ts`)

Mix and match across **5 independent dimensions + 5 architecture patterns** (auto-inferred via 6D requirement profiling with selective **Hardware Crypto KMS/HSM/TEE** policies & `OUT_OF_WHITELIST_STACK` escalation):
- **Frontend / Client (16 options)**: Web (`Vanilla ESM`, `Vue 3`, `React + Vite`, `Next.js`, `Astro`, `SvelteKit`), Mini-Programs (`Taro 4`, `UniApp Vue 3`), Mobile (`Expo RN`, `Flutter`, `Native iOS SwiftUI`, `Native Android Jetpack Compose`, `Capacitor Hybrid` — tiered by regular / centralized finance native security / non-custodial Rust core), Desktop (`Tauri v2` default for security & footprint, `Electron` for heavy media/rendering), or `Headless / API`.
- **CSS Styling (6 options)**: `Tailwind CSS v4`, `UnoCSS`, `Tailwind + DaisyUI`, `Open Props Tokens`, `CSS Modules`, `Pico CSS`.
- **UI Kit & Icons (9 options)**: `Built-in ForgeFlow UI Kit`, `shadcn/ui`, `shadcn-vue` (ToC bespoke), `Naive UI`, `Ant Design`, `Element Plus` (ToB enterprise), `Magic / Aceternity`, `DaisyUI`, or `None (custom CSS tokens)` — with mixed-UI-library blocking.
- **Backend (10 options)**: `Client Mock`, `Node Native (node:sqlite)`, `Hono`, `Fastify`, `Express`, `NestJS`, `Python FastAPI`, `Go (Gin)`, `Java Spring Boot`, and more.
- **Database (4 options)**: `No DB (Mock)`, `SQLite WAL`, `PostgreSQL`, `MySQL 8`.
- **Architecture Patterns (5 options)**: Dynamic routing with security/performance ratings, risk advisories, and on-demand middleware discipline (Redis TTL & MQ DLQ checks).

### 3. Native macOS Dynamic Island, Virtual Device Emulator & Multi-Terminal Console

- **Native macOS App & Notch-Aware Dynamic Island (`macos/ForgeFlowDesktop`)**: Runs an isolated loopback engine (`127.0.0.1` + ephemeral bearer session) inside a native Swift/AppKit shell with an expandable **Dynamic Island** positioned symmetrically around the MacBook camera notch — following whichever project you select, streaming live stage animations, approving/rejecting human gates in 1 click, auto-localizing the macOS menu bar (`中 / EN`), idling at `0%` GPU when collapsed or hidden, and verifying **Ed25519-signed OTA engine updates** (`pnpm desktop:update:keygen`).
- **Virtual Device Emulator**: App and Mini-Program builds preview and verify directly inside an interactive in-console virtual device frame — supporting WeChat capsule safe-area chrome, **multi-terminal preview switching** (Web / Mini-Program / App), sandboxed `/preview/:runId/` API routing, and simulated **weak-network, offline, GPS, and Bluetooth** states.
- **Bilingual Console (`中 / EN`)**: Instant live switching between **Simplified Chinese** and **English** across all workspace chrome, stack catalogs, aesthetic routing badges, quality modules, and log parsers with zero CJK leakage in English mode (enforced by automated tests).
- **Hierarchical Source Explorer & Human-Centric Live Activity Feed**: Collapsible domain-grouped file tree (`app/`, `miniprogram/`, `backend/`, `.pipeline/`) paired with **structured, persisted AI thinking & execution cards** — surfacing concise `Summary` & `Root Cause` conclusions, distinguishing exploratory TDD self-checks from authoritative gate verdicts, keeping strict per-stage log attribution, and tracking per-stage token & USD cost usage.

### 4. 3-Pillar Quality Verification Cockpit & Adaptive Packs (`S5`)

Every project automatically selects **only the verification packs that match its terminal and domain** (e.g., Web Responsive & A11y, Mini-Program Host & Compliance, Mobile Native & Store Compliance, Hybrid WebView & JSBridge Security, Desktop Sandbox & Anti-RCE, API Resilience, **Financial Ledger Five Laws**, **Multi-Role RBAC & Anti-IDOR**, Public SEO):

- **Security Red-Line Veto (P0 Non-Negotiable)**: Live **DAST** (SQLi/XSS/traversal/CSRF/DoS), **anti-reverse-engineering & anti-tamper checks** (stripped SourceMaps, code obfuscation, HMAC request signing & anti-replay, anti-debug), and **6-layer data-tier hardening** (loopback `127.0.0.1` binding, column-level encryption & blind indexes, strict anti-IDOR, CSP headers, parameterized SQL, financial idempotency & audit logs). Any critical finding triggers an automatic **security veto** blocking release.
- **Real-Env 6-Factor Performance Score**: Goes beyond synthetic Lighthouse checks by combining:
  1. Cold start & TTFB readiness
  2. Real concurrency throughput & tail-latency jitter (P50 / P95 / P99 / Max + hot-key contention)
  3. Overload backpressure (`429`) & recovery speed
  4. **Weak-network (Slow-3G), offline lock-safety & TCP chaos resilience**
  5. OS process RSS memory growth & soak stability
  6. Client render budgets (FCP / DOM nodes / bundle & mini-program package size) + live production Watchdog / shadow replay calibration
- **Experience & Visual Fidelity**: Locked `.pipeline/acceptance-scenarios.json` E2E playbooks, Playwright Chromium desktop/mobile captures, **pixelmatch Argos-style regression diffing**, typography/layout audits, and independent read-only **Adversarial Code Review**.

### 5. Human-in-the-Loop Checkpoints & Day-2 Operations (`S6+`)

- **Routine Checkpoints (Configurable per project)**: `GATE_0_PRD` (optional), `GATE_1_SPEC` (default ON — split review studio + prototype + Figma export), `GATE_1B_TESTS` (optional — SHA-256 test locks), `GATE_2_RELEASE` (default ON — 3-pillar cockpit + live `/preview/:runId/` or virtual device).
- **Always-On Risk Interceptors**: `GATE_DESTRUCTIVE_SQL` (blocks `DROP`/`TRUNCATE`/unbounded `DELETE` before migration), `GATE_LOOP_GUARD`, `GATE_CIRCUIT_BREAKER`, `GATE_BUDGET_EXCEEDED`, and `GATE_FREEZE_WINDOW` (auto-bypassed for P0 hotfixes).
- **AI-Prepares / CI-Executes Release Center & Auto-Topology Deploy**: Generates deterministic `.github/workflows/ci-release.yml` and Desktop Tauri/Electron notarization workflows (`latest.json`), `CHANGELOG.md`, local USB/LAN QR real-device testing, Expo EAS / WeChat `miniprogram-ci` submission, and domestic cloud guidance (`Aliyun ECS / Flow`, `Tencent CVM / CODING`). Automatically detects **single-app vs split frontend+backend topologies** (`web/frontend/client/apps/web` + `server/backend/api/apps/api`) to generate Caddy `/api/*` path-split routing, **safe database wiring** (SQLite named volume, internal-only Postgres/MySQL container with zero public ports, or external cloud RDS `DATABASE_URL`), and **ordered SSH rollout** (pre-deploy destructive SQL block → DB healthy → migration → `up -d`).
- **Team RBAC, Vault & Ops**: `admin` / `developer` / `viewer` RBAC, `HttpOnly` sessions, `ff_pat_*` tokens, rate limiting (`429`), payload caps (`413`), **AES-256-GCM** encrypted secrets (`FORGEFLOW_MASTER_KEY`), multi-target deploys (`local-sandbox`, `webhook-cd` canary, `ssh-docker`, `docker-local`, `eas-build`), **7 mobile device farm targets** (`auto`, `local-usb`, `remote-adb`, `appium-farm`, `cloud-farm`, `redroid-docker`, `contract-only`), feature kill-switches (`FF_FLAG_*`), Feishu/Slack ChatOps, and cross-iteration `.pipeline/lessons-learned.md` immunity memory.

---

## Connecting Real AI Runners (Live Web UI Config, Cloud Presets & Local Ollama)

Configure LLM providers **directly inside the Web Console (`AI Models`) with zero server restart** (encrypted at rest in SQLite), or via [`.env`](./.env.example):

- **1-Click Domestic & Global API Presets (Real-Time SSE Token Streaming)**:
  - **DeepSeek / SiliconFlow**: DeepSeek-V3 Official, DeepSeek-R1 Reasoning, SiliconFlow (`DeepSeek-V3`, `Qwen2.5-Coder-32B`)
  - **China Flagship Providers**: **Volcengine Ark** (`Agent Plan`, `Coding Plan`, `Doubao`), **Alibaba Bailian** (`Qwen-Plus`, `Coding Plan`), **Zhipu GLM** (`Coding Plan`, `GLM-4.7`), **Moonshot Kimi**, **Tencent Hunyuan**
  - **Global APIs**: **OpenAI** (`gpt-4.1`), **OpenRouter**, **Anthropic Claude**, **Google Gemini**
- **Zero-Key Local Models (`Ollama` / `vLLM` / `LM Studio`)**: Auto-discovers installed local models via `/api/tags` at `$0` token cost.
- **Local CLI Agents**: Auto-detects **`claude`** (Claude Code), **`codex`** (OpenAI Codex CLI), and **`gemini`** (Google Gemini CLI) on the host.

All generative runners support **Multi-Turn Tool-Use Coding Agent loops** (`list_files`, line-cached `read_file`, `search_code`, surgical `edit_file`, `write_file`, and targeted `run_check` with `--test-name-pattern` filtering, strict role write-scope boundaries, and sliding-window context compaction), **Aider-style `SEARCH/REPLACE` surgical blocks**, **structured Repo Map symbol indexing**, provider-aware domestic/global token pricing, and automatic `AGENTS.md` / `CLAUDE.md` discovery with exponential backoff on `429`/`5xx`.

---

## Verification & Development

```bash
pnpm typecheck             # Strict TypeScript check across server & Vue 3 web client
pnpm test                  # 63 test suites / 435 tests (anti-loop, tool-loop compaction & role guards, QA arbitration, honest design scoring, platform adapters, 1:1 Figma bridge, desktop auth & Ed25519 OTA signing, deploy topology & DB guards, anti-reverse & data-tier security, i18n zero-CJK, CDP, DAST, RBAC, Day-2 ops)
pnpm build                 # Production Vite bundle + server compile + typecheck
pnpm desktop:bundle        # Package standalone macOS ForgeFlow.app with native Dynamic Island
pnpm desktop:update:keygen # Generate Ed25519 keypair for signed desktop OTA engine updates
```

## Contributing & Security

We welcome contributions! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) and our [Code of Conduct](./CODE_OF_CONDUCT.md). For security vulnerabilities, see [SECURITY.md](./SECURITY.md).

## License & Commercial Licensing

ForgeFlow is dual-licensed under the **[PolyForm Noncommercial License 1.0.0](./LICENSE)** (verbatim official text, see [NOTICE](./NOTICE)) and a separate **[Commercial License](./COMMERCIAL-LICENSE.md)** (Copyright © 2026 `briefness`):

- **Personal Learning & Non-Commercial Use (Free)**: You may freely view, run, study, and modify ForgeFlow strictly for personal learning, research, and non-commercial purposes under [PolyForm Noncommercial 1.0.0](./LICENSE).
- **Secondary Development & Commercial Use (Prior Written Authorization Required)**: Secondary development and commercial use — including commercial SaaS, paid products, outsourcing/client delivery, or internal for-profit enterprise deployment, **whether distributed as open source or closed source** — are permitted **only after obtaining prior written Commercial License authorization**. See **[COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md)** for full details:
  - Email: [briefnessmory@gmail.com](mailto:briefnessmory@gmail.com)
  - GitHub: [@briefness](https://github.com/briefness)
  - Inquiries: Email above or open a commercial licensing inquiry via [GitHub Issues](https://github.com/briefness/forgeflow/issues).
