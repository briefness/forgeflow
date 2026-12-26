<div align="center">

# ForgeFlow

**本地 & 云端自托管全生命周期（S1–S6 + Day-2 运维）自主研发平台 — 1:1 Figma 双向桥接、内置虚拟真机、安全一票否决与线上秒级止损**

[![CI](https://github.com/briefness/forgeflow/actions/workflows/ci.yml/badge.svg)](https://github.com/briefness/forgeflow/actions/workflows/ci.yml)
[![License: PolyForm Noncommercial 1.0.0 + 商业授权](https://img.shields.io/badge/协议-仅限个人学习%20%2F%20商用须授权-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5%20(SQLite%20WAL%20%2B%20轻量依赖)-339933)](./package.json)
[![Tests](https://img.shields.io/badge/全链路与安全测试-63%20Suites%20%2F%20435%20Passing-10b981)](./tests)
[![macOS](https://img.shields.io/badge/macOS-原生客户端%20%2B%20灵动岛-111827)](./macos/ForgeFlowDesktop)
[![Docker](https://img.shields.io/badge/部署-单条%20Docker%20Compose-2496ed)](./docker-compose.cloud.yml)

**[English](./README.md)** · **简体中文**

</div>

---

**ForgeFlow** 是一个可本地单机运行、可打包为**带摄像头避让灵动岛的 macOS 原生桌面端（`ForgeFlow.app`）**、也可一键部署至团队云端服务器的 **全生命周期（S1 需求选型 → S2 架构 Schema & 艺术主创设计 → S3 任务切片 & SHA-256 锁定测试 → S4 6 层防死循环自愈开发 → S5 安全/性能/体验三柱验收与虚拟真机 → S6 金丝雀发布 & Day-2 自动回滚热修）自主研发编排平台**。后端基于 **Node.js 22 原生 `node:sqlite` WAL + 精选轻量依赖（`Hono`、`Zod`、`Playwright Core`、`pixelmatch`）** 构建，前端搭载支持 **中英文实时切换（`中 / EN`）** 的 **Vue 3 Web 控制台**。

![ForgeFlow 实时控制台 — S1–S6 流水线、交互式设计原型沙箱与一键导出 Figma](./docs/assets/forgeflow-hero-gate1.png)

---

## 为什么选择 ForgeFlow？（直击 AI 编程与安全交付痛点）

大多数 AI 编程工具止步于“生成代码片段”，甚至在跑不过测试时任由大模型删改断言伪造绿灯。ForgeFlow 专为**可验证、可防御、可协同、可兜底的真实工程交付**而生：

| 真实研发痛点 | 普通 Vibe Coding / 常规 Agent | ForgeFlow 解决方案 |
| :--- | :--- | :--- |
| **AI 写不过测试就偷偷删断言** | 假绿灯带病上线，业务逻辑悄悄损坏 | **SHA-256 测试防篡改哈希锁** + **S3 加锁前 AC 覆盖率与死锁预检** + **独立防作弊 QA 测试契约仲裁**（锁定断言与冻结规格冲突时自动合规修正，严禁删减用例）+ **Stryker 式增量变异测试** |
| **界面一股蓝紫渐变 AI 味，设计师改不了且成品跑偏** | 只能看死网页，进不了设计流程，成品与设计稿两张皮 | **独立 `creative-director` 艺术主创 + 概念预构思与审美记忆库 + 120fps 动效与真 3D Globe/WebGL 底座** + **1:1 Figma 双向桥接插件** + **设计稿 1:1 确定性注入源码**（Web / 小程序 WXSS / Expo RN 设计令牌与矢量图标）+ **S5 像素级还原度门禁** |
| **技术栈与 UI 组件库写死、代码堆成巨型单文件** | 千篇一律模板，难维护难扩展 | **五维动态技术栈选择器**（前端 Web / 小程序 / 移动 App / 桌面端 / API、CSS 样式库、UI 组件库、后端、数据库）+ **Ports & Adapters 模块拆分治理** |
| **生成产物易被攻击、被 AI 逆向破解** | 暴露 SourceMap、SQL 拼接、IDOR 越权、数据库裸露 `0.0.0.0` | **防 AI 逆向与反篡改门禁**（去 SourceMap、代码混淆、请求签名防重放、防调试）+ **数据端 6 层纵深防御**（仅绑 `127.0.0.1`、列级加密与盲索引、防 IDOR、CSP、参数化 SQL、金融级幂等与审计） |
| **存量旧项目（Brownfield）被乱改风格** | 强塞新组件库、全仓扫描被历史债卡死 | **自动识别 `preserve-existing` 保持原风格**、**Diff-Only 增量门禁**、自动探测 `Node/Python/Go/Rust/Java` 原生命令并支持**隔离分支自动提 GitHub PR** |
| **需求模糊导致架构跑偏** | 盲猜硬写或连问 10 个琐碎问题 | **红灯架构分叉 + 冻结契约**：常规细节 0 交互静默补全，不可逆架构分叉只弹 1–3 道带默认值的单选题，并只读冻结 `.pipeline/02-spec.md` 与 `.pipeline/design-brief.json` |
| **报错死循环烧光预算，甚至误写 `DROP TABLE`** | 同错反复横跳烧钱，或自动迁移直接删线上表 | **多轮 Tool-Use 编码 Agent**（角色职责写护栏 + 滑动窗口无损上下文压缩 + S5 状态哈希门禁去重）、**Fast AutoFix** 快修路由、**L2 死路回滚与换路重写**、**6 层防死循环引擎**、**`GATE_DESTRUCTIVE_SQL` 高危审批**与国内外模型精准计费/分阶段成本账本 |
| **Mock 测试全绿，真浏览器/弱网/手机一跑就白屏** | 缺少真浏览器、虚拟真机、动态安全与并发实测 | **真可用与后端 Day-1 铁律**（刷新持久化、防连点重复提交、请求风暴守卫、后端 5 条红线否决、`X-Request-Id`）、**安全/性能/体验三柱驾驶舱**、**内置虚拟真机**、**Playwright 无头 Chromium**、**双关 VLM 视觉评审**与 **DAST / 混沌注入** |
| **上线后半夜崩了没人管** | 依赖人工起床救火排查 | **Watchdog 线上探活** → **一键秒级回滚历史 Release Tag** → **原生接警 Sentry / Alertmanager** → **AI 自动热修并锁死复现回归测试** |

---

## 30 秒极速体验（无需先配大模型 API Key）

ForgeFlow 默认内置零成本的确定性沙箱引擎 **`builtin-sandbox`**——无需填写任何大模型密钥，30 秒内即可在本地完整跑通 **S1–S6 流水线、交互式设计原型、1:1 Figma 导出、虚拟真机与 Chromium 验收及线上回滚演练**；随后随时可在控制台在线配置国内外大模型或宿主机 `claude` / `codex` / `gemini` CLI 驱动真实业务编码。

### 方式一：本地开发 / 单机自用

> 环境要求：**Node.js >= 22.5**（使用内置 `node:sqlite`）与 **pnpm >= 10**（可执行 `corepack enable`）。

```bash
git clone https://github.com/briefness/forgeflow.git
cd forgeflow
pnpm install

# 开发热更新模式（后端 API :4318 + Vite Web 控制台 :5178）
pnpm dev

# 或一键生产打包并启动统一服务（访问 http://127.0.0.1:4318）
pnpm build && pnpm start
```

### 方式二：云端团队服务器 Docker 一键部署

官方 [Dockerfile](./Dockerfile) 默认内置 `git`、`chromium`（含中文字体与 512MB `/dev/shm`）、`openssh-client`、`docker-cli` 与 `android-tools (adb)`，容器内开箱即支持真浏览器截图与多端发布：

```bash
# 默认完整版（团队 RBAC 多用户模式，首次打开 http://localhost:4318 注册管理员账号）
FORGEFLOW_HOST_DATA_DIR=$(pwd)/data docker compose -f docker-compose.cloud.yml up -d --build

# 可选：同时拉起开源云手机容器（ReDroid，适合无物理真机的 Linux 云服务器做移动端真机验收）
FORGEFLOW_HOST_DATA_DIR=$(pwd)/data docker compose -f docker-compose.cloud.yml --profile mobile-redroid up -d --build
```

### 方式三：macOS 原生桌面端 & 灵动岛（`ForgeFlow.app`）

内置基于 Swift/AppKit 的原生 macOS 客户端（`macos/ForgeFlowDesktop`），配备**自动避开 MacBook 摄像头刘海区的桌面灵动岛**（跟随当前所选项目实时展示阶段动画、支持点击展开详情抽屉、支持直接在灵动岛一键审批/驳回人工卡点）以及 **Ed25519 数字签名远程热更新**：

```bash
# 一键构建独立 macOS 应用包 dist/macos/ForgeFlow.app（内置引擎、Web 界面、生产依赖与本地 Node 运行时）
pnpm desktop:bundle
open dist/macos/ForgeFlow.app

# 可选：与本地 Web 端共用同一份 ./data 数据库、模型配置与历史项目工作区启动
FORGEFLOW_DATA_DIR="$PWD/data" dist/macos/ForgeFlow.app/Contents/MacOS/ForgeFlowDesktop >/dev/null 2>&1 &
```

---

## 全生命周期架构

```mermaid
flowchart LR
  S1["S1 需求与五维栈识别"] --> G0{"Gate 0 PRD 边界确认（可选）"}
  G0 -->|通过| S2["S2 架构 Schema & AI 创意主创设计"]
  G0 -->|退回修订| S1
  S2 --> G1{"Gate 1 架构 + 交互原型 & 1:1 Figma 桥接"}
  G1 -->|通过| S3["S3 任务拆解与 SHA-256 测试锁定"]
  G1 -->|退回修订| S2
  S3 --> G1B{"Gate 1.5 锁定验收用例确认（可选）"}
  G1B -->|通过| S4["S4 编码、高危 SQL 审批与 6 层防死循环自愈"]
  G1B -->|退回修订| S3
  S4 --> S5["S5 三柱验收（安全一票否决 / 6 维实测性能 / 体验与虚拟真机）"]
  S5 --> G2{"Gate 2 多端预发试玩 & 上线审批"}
  G2 -->|准予发布| S6["S6 多目标灰度部署与 Release Tag"]
  S6 --> WD["Day-2 Watchdog 巡检 / Sentry & Alertmanager 接警"]
  WD -->|线上异常| RB["秒级回滚历史 Release Tag"]
  RB --> HF["一键 AI 热修 + 锁死回归测试 → 重走 S4-S6 自动结单"]
```

---

## 核心亮点能力

### 1. 千人千面反 AI 味设计系统 & 1:1 Figma 双向桥接（`src/core/design-system.ts`、[figma-plugin/](./figma-plugin/README.md)）

- **独立艺术主创 + 全端审美控制体系**：S2 在共享 `brandDna` 上叠加**概念发散预构思（Verbalized Ideation）**、**跨领域审美与灵感记忆库**、**本地定制矢量/视觉资产生成**、**4 套原生 `Platform Adapter`**（Web / 桌面端 / 小程序 / 移动端 App）以及内置 **120fps 动效与真 3D Globe/WebGL 舞台底座**（强制 `DPR <= 2`、离屏 `0%` GPU 自动休眠）。经 Gate 1 确认的 `.pipeline/design-prototype.html` 会 **1:1 确定性编译注入**至 Web（`public/`）、小程序（`styles/design-tokens.wxss`）或 Expo RN（`app/src/design/tokens.ts` + 矢量 `PrototypeIcons.tsx`）单源运行壳，彻底杜绝预览与成品两张皮。
- **1:1 Figma 双向桥接插件（免费版桌面端即用）**：安装内置 [ForgeFlow 1:1 Figma Bridge 插件](./figma-plugin/README.md)（`Plugins → Development → Import plugin from manifest...`），通过 `.figma-scene.json` 实现像素级双向导入/导出，完整还原画板、矢量 SVG、渐变、阴影、毛玻璃、字体与 W3C Variables。
- **多画板矢量 SVG 与双向设计工作台**：同时自动生成纯矢量多画板 **`.pipeline/design-figma.svg`（色板与 WCAG 对比度 + Desktop `1440×900` + Mobile `390×844`）** 与 **`.pipeline/design-tokens.figma.json`**，支持一键 **`复制至 Figma (⌘V)`** 及随时导出/编辑/重导 `.html`、`.svg`、`.json`/`.css` 与最多 4 张参考图；既有 `repoUrl` 自动进入 `preserve-existing` 保持原风格。

![ForgeFlow 自动生成的三画板 Figma 可编辑矢量分层设计稿预览](./docs/assets/figma-artboards-preview.svg)

### 2. 「安全与性能优先」动态技术栈选型引擎（`src/core/profiles/framework-catalog.ts`）

通过 **6 维需求画像** 在 **5 个技术栈维度 + 5 种架构模式** 间动态路由，内置安全/性能评级、风险提示、按需 **硬件加密（KMS / HSM / TEE）** 策略与 `OUT_OF_WHITELIST_STACK` 越界确认：
- **前端 / 客户端（16 项）**：Web（`原生 ESM`、`Vue 3`、`React + Vite`、`Next.js`、`Astro`、`SvelteKit`）、小程序（`Taro 4`、`UniApp Vue 3`）、移动端（`Expo RN`、`Flutter`、`原生 iOS SwiftUI`、`原生 Android Compose`、`Capacitor Hybrid` — 按普通/中心化金融原生安全壳/非托管 Rust 核心分级）、桌面端（默认优先 `Tauri v2`，重音视频选 `Electron`）、`纯后端 / API`。
- **CSS 样式库（6 项）**：`Tailwind v4`、`UnoCSS`、`Tailwind + DaisyUI`、`Open Props Tokens`、`CSS Modules`、`Pico CSS`。
- **UI 组件库与图标（9 项）**：`内置 UI Kit`、`shadcn/ui`、`shadcn-vue`（ToC 强定制）、`Naive UI`、`Ant Design`、`Element Plus`（ToB 中后台）、`Magic / Aceternity`、`DaisyUI`、`无 UI 库（纯手写 Tokens）`（严禁混用两套 UI 库）。
- **后端框架（10 项）**：`纯前端 Mock`、`Node Native (node:sqlite)`、`Hono`、`Fastify`、`Express`、`NestJS`、`Python FastAPI`、`Go (Gin)`、`Java Spring Boot` 等。
- **数据库（4 项）**：`无 DB (Mock)`、`SQLite WAL`、`PostgreSQL`、`MySQL 8`。
- **架构模式（5 项）**：配合按需中间件纪律（Redis 必须设 TTL、MQ 必须配重试退避与 DLQ）。

### 3. macOS 原生灵动岛、内置虚拟真机测试台 & 以人为本的实时日志

- **macOS 原生桌面端 & 灵动岛（`macos/ForgeFlowDesktop`）**：原生 Swift/AppKit 容器通过 `127.0.0.1` 回环鉴权隔离拉起引擎，顶部**灵动岛**精准避让摄像头刘海区对称排布，实时同步当前切换项目的执行阶段与精致状态动效，支持展开查看进度详情并**直接在灵动岛内一键放行或打回卡点**；系统顶部菜单栏随系统语言自动切换中英文（`中 / EN`），折叠/后台态 `0%` GPU 占用，并支持基于 **Ed25519 签名的远程热更新**（`pnpm desktop:update:keygen`）。
- **内置虚拟真机测试台（Virtual Device Emulator）**：App 与小程序验收和预发试玩直接在控制台虚拟真机内运行，支持**微信小程序胶囊避让**、**多端区分预览**（Web / 小程序 / App）、沙盒 `/preview/:runId/` 接口代理以及**弱网、离线、定位、蓝牙**等底层能力模拟。
- **中英文双语实时切换（`中 / EN`）**：覆盖侧边栏、五维技术栈目录、审美实时路由徽标、质量驾驶舱、弹窗表单与日志解析器，英文模式下经自动化测试保障 **零 CJK 残留**。
- **层级源码浏览器 & 面向人阅读的 AI 执行动态流**：按工程域自动分组折叠源码树（`app/`、`miniprogram/`、`backend/`、`.pipeline/`），实时卡片提炼中文 **「方案结论」与「根因定位」**，智能区分编码期 TDD 探索自检与权威门禁结果（绝不误报红灯），严格保证跨阶段动作日志归属准确，并按阶段精细统计 Token 与美元开销。

### 4. 安全 / 性能 / 体验三柱独立验收驾驶舱（`S5`）

按项目类型**按需匹配专属验收包**（Web 响应式与无障碍、小程序宿主合规、移动 App 应用商店合规、Hybrid WebView 安全、桌面端沙箱防 RCE、API 契约与韧性、**金融账本五铁律**、**多角色 RBAC 与防 IDOR**、公开站 SEO）：

- **安全一票否决制（P0 最高优先级）**：集成动态 **DAST**（SQLi / XSS / 路径穿越 / 畸形包 DoS）、**防 AI 逆向与反篡改扫描**（去 SourceMap、混淆、请求签名防重放、防调试）及 **数据端 6 层纵深防御**（仅绑定 `127.0.0.1`、列级加密与盲索引、严格防 IDOR、CSP 响应头、参数化 SQL、金融幂等与审计）。任一高危项触发**一票否决，阻断发布**。
- **真实环境 6 维性能综合评分**（超越单纯 Lighthouse）：
  1. 冷启动与首字节 TTFB 就绪
  2. 真实并发吞吐与尾延迟抖动（P50 / P95 / P99 / Max + 热点 Key 争用）
  3. 过载回压（`429`）与雪崩恢复速度
  4. **弱网（Slow-3G）、离线防锁死与 TCP 混沌自愈**
  5. 进程 RSS 内存驻留与长稳斜率
  6. 多端渲染预算（FCP / DOM 节点 / 静态包体与小程序主包体积）+ 线上哨兵与影子流量校准
- **体验与视觉还原度**：SHA-256 锁定业务验收剧本（`.pipeline/acceptance-scenarios.json`）、Playwright 无头 Chromium 双端截图、**pixelmatch 逐像素回归对比**、排版几何审计与独立只读上下文**对抗式 Code Review**。

### 5. 人工审核矩阵与 Day-2 自动止损（`S6+`）

- **按需可配的常规卡点**：`GATE_0_PRD`（可选）、`GATE_1_SPEC`（默认开启，分屏审阅 + 原型 + Figma 导出）、`GATE_1B_TESTS`（可选，SHA-256 测试锁）、`GATE_2_RELEASE`（默认开启，三柱验收驾驶舱 + `/preview/:runId/` 或虚拟真机试玩）。
- **零配置高危风险拦截**：`GATE_DESTRUCTIVE_SQL`（迁移前拦截 `DROP`/`TRUNCATE`/无条件 `DELETE`）、`GATE_LOOP_GUARD`、`GATE_CIRCUIT_BREAKER`、`GATE_BUDGET_EXCEEDED` 与 `GATE_FREEZE_WINDOW`（P0 紧急热修自动破窗）。
- **「AI 准备发布物 · CI 执行上架」与自动拓扑部署**：自动生成 `.github/workflows/ci-release.yml` 与桌面端 Tauri/Electron 公证发布流（`latest.json`）、`CHANGELOG.md`、本地 USB/LAN 二维码真机调试、Expo EAS / 微信 `miniprogram-ci` 上架通道，以及国内云指引（**阿里云 ECS / 云效 Flow**、**腾讯云 CVM / CODING**）。支持**非固定目录自动探测单容器或前后端双容器**（Caddy `/api/*` 路径分流）、**3 种数据库形态自动适配**（SQLite 持久化卷 / 内网零公网暴露 Postgres·MySQL 容器 / 外部云 RDS `DATABASE_URL`）与 **SSH 有序发布（破坏性 SQL 拦截 → DB 就绪 → 迁移 → 滚动上线）**。
- **团队安全、发布适配器与运维闭环**：`admin` / `developer` / `viewer` RBAC、`HttpOnly` 会话、`ff_pat_*` Token、防爆破 `429`、包体上限 `413`、**AES-256-GCM** 密钥加密（`FORGEFLOW_MASTER_KEY`）、多目标发布（`local-sandbox`、`webhook-cd` 金丝雀、`ssh-docker`、`docker-local`、`eas-build`）、**7 种移动端真机池策略**（`auto`、`local-usb`、`remote-adb`、`appium-farm`、`cloud-farm`、`redroid-docker`、`contract-only`）、免发版特性开关（`FF_FLAG_*`）、飞书/Slack ChatOps 与跨迭代踩坑免疫记忆库（`.pipeline/lessons-learned.md`）。

---

## 接入真实大模型与本地免费 Ollama（网页端免重启配置 & 实时流式输出）

直接在控制台左侧点击 **「AI 模型引擎」** 即可在线配置并即时生效（密钥支持 AES-256-GCM 加密落盘），也可通过 [`.env`](./.env.example) 预设：

- **国内外主流厂商一键预设（SSE 实时流式输出）**：
  - **DeepSeek / 硅基流动**：DeepSeek-V3 官方、DeepSeek-R1 深度推理、硅基流动（`DeepSeek-V3`、`Qwen2.5-Coder-32B`）
  - **国内旗舰大模型**：**火山方舟**（`Agent Plan` / `Coding Plan` / 豆包按量版）、**阿里云百炼**（通义千问 Plus / `Coding Plan`）、**智谱 GLM**（`Coding Plan` / `GLM-4.7`）、**月之暗面 Kimi**、**腾讯混元**
  - **海外官方 API**：**OpenAI**（`gpt-4.1`）、**OpenRouter**、**Anthropic Claude**、**Google Gemini**
- **免 Key 本地模型（`Ollama` / `vLLM` / `LM Studio`）**：自动通过 `/api/tags` 探测本机已拉取模型，`$0` 成本运行。
- **本机 CLI Agent**：自动识别宿主机 **`claude`**（Claude Code）、**`codex`**（OpenAI Codex CLI）与 **`gemini`**（Google Gemini CLI）。

所有生成式 Runner 均内置支持 **多轮 Tool-Use 编码 Agent 循环**（`list_files`、行级缓存 `read_file`、`search_code`、精准 `edit_file`、`write_file` 与支持 `--test-name-pattern` 定向过滤的 `run_check`，配角色职责写边界护栏与滑动窗口历史压缩）、**Aider 式 `SEARCH/REPLACE` 精准补丁**、**Repo Map 符号索引**、国内外模型差异化精准费率计算，以及 `AGENTS.md` / `CLAUDE.md` 自动发现与 `429`/`5xx` 指数退避重试。

---

## 本地验证与桌面端打包命令

```bash
pnpm typecheck             # TypeScript 前后端严格类型检查
pnpm test                  # 63 个测试套件 / 435 项测试（防死循环 / Tool-Loop 压缩与职责护栏 / QA 独立仲裁 / 诚实设计评分 / 四端适配 / 1:1 Figma 桥接 / 桌面端鉴权与 Ed25519 热更新签名 / 双容器拓扑与 DB 守卫 / 防逆向与数据层安全 / 双语零残留 / CDP / DAST / RBAC / Day-2 运维）
pnpm build                 # 生产前端打包 + 服务端编译 + 类型校验
pnpm desktop:bundle        # 构建自带灵动岛与本地运行时的 macOS 原生应用 dist/macos/ForgeFlow.app
pnpm desktop:update:keygen # 生成桌面端远程热更新 Ed25519 签名密钥对
```

## 参与贡献与安全披露

欢迎提交 Issue 与 PR！请参阅 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [行为准则 (CODE_OF_CONDUCT.md)](./CODE_OF_CONDUCT.md)。若发现安全漏洞，请按 [SECURITY.md](./SECURITY.md) 私密上报。

## 许可协议与商业授权

本项目采用 **[PolyForm Noncommercial License 1.0.0](./LICENSE)**（根目录为官方英文原文，请同时保留 [NOTICE](./NOTICE)）与 **[商业授权（Commercial License）](./COMMERCIAL-LICENSE.md)** 双轨许可模式（Copyright © 2026 `briefness`）：

- **个人学习与非商业使用（免费）**：你可以依据 [PolyForm Noncommercial 1.0.0](./LICENSE) 免费阅读、运行、学习与修改本项目代码，但**仅限个人学习、研究与非商业用途**。
- **二次开发与商业化（须事先取得书面授权）**：本项目**允许二次开发与商业化**，但无论是否将修改后的代码开源，任何商业用途（包括但不限于商业 SaaS 运营、收费产品、外包/客户项目交付、盈利性企业内部业务部署及品牌定制），**都必须事先联系作者取得正式书面商业授权**，详见 **[COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md)**：
  - 联系邮箱：[briefnessmory@gmail.com](mailto:briefnessmory@gmail.com)
  - GitHub 主页：[@briefness](https://github.com/briefness)
  - 授权咨询：请发送邮件至上述邮箱或通过 [GitHub Issues](https://github.com/briefness/forgeflow/issues) 提交咨询。
