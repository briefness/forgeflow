<div align="center">

# ForgeFlow

**本地 & 云端自托管全生命周期（S1–S6 + Day-2 运维）自主研发平台 — 从反 AI 味创意设计（一键进 Figma）到防篡改真实验收与线上秒级止损**

[![CI](https://github.com/briefness/forgeflow/actions/workflows/ci.yml/badge.svg)](https://github.com/briefness/forgeflow/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3%20%2B%20商业授权-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.5%20(后端零第三方运行时依赖)-339933)](./package.json)
[![Tests](https://img.shields.io/badge/全链路与安全测试-93%20Passing-10b981)](./tests)
[![Docker](https://img.shields.io/badge/部署-单条%20Docker%20Compose-2496ed)](./docker-compose.cloud.yml)

**[English](./README.md)** · **简体中文**

</div>

---

**ForgeFlow** 是一个可本地单机运行、也可一键部署至团队云端服务器的 **全生命周期（S1 需求选型 → S2 架构 Schema & 艺术主创设计 → S3 任务切片 & SHA-256 锁定测试 → S4 6 层防死循环自愈开发 → S5 真无头 Chrome CDP / VLM 视觉 / DAST / 混沌四维验收 → S6 金丝雀发布 & Day-2 自动回滚热修）自主研发编排平台**。后端纯基于 **Node.js 22 原生标准库（`node:sqlite` WAL）** 构建，**零第三方后端 npm 运行时依赖**，前端搭载开箱即用的 **Vue 3 Web 控制台**。

![ForgeFlow 实时控制台 — S1–S6 流水线、交互式设计原型沙箱与一键导出 Figma](./docs/assets/forgeflow-hero-gate1.png)

---

## 为什么选择 ForgeFlow？（直击 AI 编程六大死穴）

大多数 AI 编程工具止步于“生成代码片段”，甚至在跑不过测试时任由大模型删改断言伪造绿灯。ForgeFlow 专为**可验证、可协同、可兜底的真实工程交付**而生：

| 真实研发痛点 | 普通 Vibe Coding / 常规 Agent | ForgeFlow 解决方案 |
| :--- | :--- | :--- |
| **AI 写不过测试就偷偷删断言** | 假绿灯带病上线，业务逻辑悄悄损坏 | **SHA-256 测试文件防篡改哈希锁**（违规自动从 Git 还原并熔断）+ **Stryker 式增量变异测试**直接揪出“水测试” |
| **界面一股蓝紫渐变 AI 味，设计师改不了且成品跑偏** | 只能看死网页，进不了设计流程，成品与设计稿两张皮 | **独立 `creative-director` 艺术主创 + 内置 Shadcn/Lucide 风格 UI 图标库与 120fps 动效引擎** + **随时双向导入导出设计工坊**（HTML / Figma SVG / W3C Variables）+ **S5 像素级设计稿还原度门禁** |
| **技术栈与 UI 组件库写死、代码堆成巨型单文件** | 千篇一律模板，难维护难扩展 | **四维动态技术栈选择器**（前端 `原生 ESM/Vue 3/React/Next/Astro/SvelteKit/Expo`、UI 库 `内置 UI Kit/shadcn/ui/shadcn-vue/Magic/Element Plus/Naive UI/Ant Design/DaisyUI/无`、后端 `纯前端 Mock/Node Native/Hono/Fastify/Express/NestJS/FastAPI/Go`、数据库）+ **Ports & Adapters 模块拆分治理** |
| **存量旧项目（Brownfield）被乱改风格** | 强塞新组件库、全仓扫描被历史债卡死 | **自动识别 `preserve-existing` 保持原风格**、**Diff-Only 增量门禁**、自动探测 `Node/Python/Go/Rust/Java` 原生命令并支持**隔离分支自动提 GitHub PR** |
| **报错死循环烧光预算，甚至误写 `DROP TABLE`** | 同错反复横跳烧钱，或自动迁移直接删线上表 | **6 层防死循环引擎**（错误指纹去重 / Git 状态振荡 / 爆炸半径拦截）+ **执行迁移前 `GATE_DESTRUCTIVE_SQL` 高危人工审批** + 美元预算硬熔断 |
| **Mock 测试全绿，真浏览器/弱网一跑就白屏** | 缺少真浏览器渲染、动态安全与并发实测 | **零依赖直连无头 Chrome CDP**（桌面+移动双端截图）、**多模态 VLM 视觉 QA**、**DAST 动态注入扫描**、**TCP 闪断混沌测试**与 **30 并发 P95 基线** |
| **上线后半夜崩了没人管** | 依赖人工起床救火排查 | **Watchdog 线上探活** → **一键秒级回滚历史 Release Tag** → **原生接警 Sentry / Alertmanager** → **AI 自动热修并锁死复现回归测试** |

---

## 30 秒极速体验（无需先配大模型 API Key）

ForgeFlow 默认内置零成本的确定性沙箱引擎 **`builtin-sandbox`**——无需填写任何大模型密钥，30 秒内即可在本地完整跑通 **S1–S6 流水线、交互式设计原型、一键导出 Figma 图层、真浏览器 CDP 验收与线上回滚演练**；随后随时可在 `.env` 中接入 `OpenAI` / `Anthropic` / `Gemini` 或宿主机 `claude` / `codex` CLI 驱动真实业务编码。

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

---

## 全生命周期架构

```mermaid
flowchart LR
  S1["S1 需求与栈识别"] --> G0{"Gate 0 PRD 边界确认（可选）"}
  G0 -->|通过| S2["S2 架构 Schema & AI 创意主创设计"]
  G0 -->|退回修订| S1
  S2 --> G1{"Gate 1 架构 + 交互原型 & Figma 导出拍板"}
  G1 -->|通过| S3["S3 任务拆解与 SHA-256 测试锁定"]
  G1 -->|退回修订| S2
  S3 --> G1B{"Gate 1.5 锁定验收用例确认（可选）"}
  G1B -->|通过| S4["S4 编码、高危 SQL 审批与 6 层防死循环自愈"]
  G1B -->|退回修订| S3
  S4 --> S5["S5 四维真实验收（Chrome CDP / VLM 视觉 / DAST / 弱网 / 压测）"]
  S5 --> G2{"Gate 2 实时预发试玩 & 上线审批"}
  G2 -->|准予发布| S6["S6 多目标灰度部署与 Release Tag"]
  S6 --> WD["Day-2 Watchdog 巡检 / Sentry & Alertmanager 接警"]
  WD -->|线上异常| RB["秒级回滚历史 Release Tag"]
  RB --> HF["一键 AI 热修 + 锁死回归测试 → 重走 S4-S6 自动结单"]
```

---

## 核心亮点能力

### 1. 千人千面反 AI 味设计系统 & 一键直通 Figma（`src/core/design-system.ts`）

- **独立艺术主创 + 无头渲染 VLM 自审闭环**：接入生成式大模型时，S2 将系统架构与 `creative-director` 艺术主创解耦——从产品本质推导视觉隐喻与招牌交互载体，从零原创 `DESIGN.md`、物理同源 `.pipeline/design-tokens.css` 与可交互原型 `.pipeline/design-prototype.html`，并自动拉起无头 Chrome 真机渲染截图交由多模态 VLM 自审打磨；内置 Anti-Slop 门禁（拦截紫蓝渐变、悬浮光球、裸 `outline-none`、`transition: all` 与假大空文案）。
- **一键复制粘贴进 Figma 成可编辑矢量图层**：自动同步产出纯矢量多画板 **`.pipeline/design-figma.svg`（01 设计系统色板与 WCAG 对比度画板 + 02 Desktop `1440×900` + 03 Mobile `390×844`，零 `<foreignObject>`）** 与 **W3C DTCG 标准 `.pipeline/design-tokens.figma.json`**。在控制台点击 **`复制至 Figma (⌘V)`**，切换到 Figma 画布按 `⌘V` / `Ctrl+V` 即可粘贴为可双击改字、改色的原生分层画板。
- **设计稿工作台（随时导出 → 编辑 → 再导入）与 1:1 像素级同源还原**：支持在任意阶段通过「设计稿工作台」随时导出并重新导入修改后的交互原型（`.html`）、Figma 分层矢量稿（`.svg` / `Copy as SVG`）、Variables（`.json` / `.css`）及最多 4 张参考图（区分「精确设计稿还原」与「风格情绪板」）；S3 自动将确认后的设计稿 1:1 注入前端骨架，S5 视觉 QA 自动比对设计稿与成品截图/DOM 结构一致性；克隆既有 `repoUrl` 时自动切换 `preserve-existing` 严格沿用原仓库组件库与样式，绝不乱出新稿。

![ForgeFlow 自动生成的三画板 Figma 可编辑矢量分层设计稿预览](./docs/assets/figma-artboards-preview.svg)

### 2. 一切从用户出发的人工审核矩阵（少打扰 + 危险必拦 + 同屏决策）

- **按需可配的常规阶段卡点（支持一键切换云端无人值守模式）**：
  - **卡点 0（`GATE_0_PRD`，可选）**：S1 后同屏核对 PRD 范围与选型，避免复杂需求一开始就跑偏。
  - **卡点 1（`GATE_1_SPEC`，默认开启）**：同屏聚合交互式 UI 原型沙箱、Figma 导出栏、PRD & 数据库 DDL 摘要，支持 `+ 仅调整 UI 视觉/动效` / `+ 调整表结构/接口` 快捷定向打回。
  - **卡点 1.5（`GATE_1B_TESTS`，可选）**：在 S4 消耗主要编码预算前，同屏确认垂直任务切片、业务验收剧本与即将建立 SHA-256 哈希锁的测试清单。
  - **卡点 2（`GATE_2_RELEASE`，默认开启）**：内嵌上线决策摘要（四维验证分、AC 覆盖率、对抗审查结论、自愈轮次）及 **「一键启动实时预发试玩 ↗」（`/preview/:runId/`）**。
- **零配置高危风险自动熔断（无人值守下依然强制保护）**：
  - **`GATE_DESTRUCTIVE_SQL`**：在执行 `migrate` 触碰数据库前自动拦截 `DROP TABLE` / `DROP COLUMN` / `TRUNCATE` / 无条件 `DELETE`（团队模式下仅限 `admin` 授权放行，或打回改写为兼容迁移）。
  - **`GATE_LOOP_GUARD` / `GATE_CIRCUIT_BREAKER` / `GATE_BUDGET_EXCEEDED` / `GATE_FREEZE_WINDOW`**：防死循环提前熔断、篡改测试锁拦截、美元预算熔断与周末/节假日发布冻结窗（P0 紧急事故热修自动破窗）。

### 3. 四维真实验收、对抗式代码审查与移动端 7 种真机池（`S5`）

- **锁死式业务验收剧本引擎**：S3 自动生成并 SHA-256 锁死 `.pipeline/acceptance-scenarios.json`，S5 驱动真实无头 Chrome CDP 逐步执行路由跳转、填表点击、强制刷新持久化核验与状态流转，失败自动留存 URL、Console/API 报错与现场截图。
- **动态安全 DAST、混沌故障与像素/流量比对**：隔离起服实测 SQLi / XSS / 路径穿越 / 畸形包 DoS、Slow-3G 慢分片、并发 TCP 闪断风暴、30 并发 P95 延迟基线、**Argos 式版本间 PNG 逐像素回归对比**与 **GoReplay 式生产只读影子流量回放**，并由独立只读上下文的 **对抗式 Code Review Agent** 拦截高危漏洞自动回流 S4。
- **移动端 7 种真机池策略**：覆盖 `auto`、`local-usb`、`remote-adb`（GADS/Sonic/STF）、`appium-farm`、`cloud-farm`、`redroid-docker` 与 `contract-only`。

### 4. 团队 RBAC、密钥静态加密、金丝雀灰度与 Day-2 自动止损（`S6+`）

- **企业级安全隔离**：支持本地免登录（`local`）与团队 RBAC（`team`：`admin` / `developer` / `viewer` + `ff_pat_*` Token + 登录防爆破 `429` + 包体上限 `413` + `FORGEFLOW_MASTER_KEY` 项目密钥 **AES-256-GCM 静态加密落盘**）。
- **多目标发布与群聊 ChatOps**：内置 `local-sandbox`、`webhook-cd`（HMAC 签名 + 10% → 100% 金丝雀灰度放量）、`ssh-docker`、`docker-local`、`eas-build` 发布适配器，支持 OpenFeature 式免发版特性开关（`FF_FLAG_*`）及飞书/Slack 机器人指令（`/build`、`/status`、`/approve`、`/rollback`）。
- **跨迭代踩坑免疫记忆库**：自动将历史线上事故与人工打回批注脱敏沉淀至 `.pipeline/lessons-learned.md`（带提示词注入准入过滤），后续迭代自动注入上下文防止复发。

---

## 接入真实大模型与本地免费 Ollama（支持网页端免重启配置 & 实时流式输出）

1. **网页端免重启即配即用**：无需改服务器 `.env` 或重启容器，直接在控制台左侧点击 **「AI 模型与本地 Ollama」** 即可在线配置 **OpenAI / DeepSeek / OpenRouter / 硅基流动 / Anthropic Claude / Google Gemini**（密钥支持 AES-256-GCM 加密落盘），或**一键自动探测本机免 Key 的 Ollama / vLLM / LM Studio 本地模型**（同时自动识别宿主机 `claude`、`codex`、`gemini` 三大 CLI Agent）；所有直连 API Runner 均支持 **SSE 实时流式输出（含 DeepSeek R1 思考流实时回显）**，彻底告别长耗时生成时的“假死等待”。
2. **生产云端加固**：建议开启 `FORGEFLOW_AUTH_MODE=team`、`FORGEFLOW_COOKIE_SECURE=true` 与 `FORGEFLOW_MASTER_KEY`，并在 Nginx 反向代理中设置 `proxy_buffering off;` 以保证 SSE 实时日志流零延迟推送，同时挂载持久化备份 `data/` 目录。

---

## 本地验证命令

```bash
pnpm typecheck   # TypeScript 前后端严格类型检查
pnpm test        # 63 项全链路测试（防死循环 / 创意设计与 Figma 导出 / 在线模型配置与流式输出 / 多级卡点 / 真 Chrome CDP / DAST / Day-2 运维）
pnpm build       # 生产前端打包 + 服务端编译 + 类型校验
```

## 参与贡献与安全披露

欢迎提交 Issue 与 PR！请参阅 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [行为准则 (CODE_OF_CONDUCT.md)](./CODE_OF_CONDUCT.md)。若发现安全漏洞，请按 [SECURITY.md](./SECURITY.md) 私密上报。

## 开源协议与商业授权（双许可）

本项目采用 **[GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE)** 与 **商业授权（Commercial License）** 双许可模式（Copyright © 2026 `briefness`）：

- **个人学习与开源使用（遵循 AGPL-3.0）**：你可以免费下载、学习、研究与修改本项目代码。请注意 `AGPL-3.0` 具有**强传染性（Copyleft）**：如果你基于本项目进行二次开发、分发或对外提供网络/SaaS 服务，**必须保留原作者版权声明，并将修改及衍生代码的全部源码以 AGPL-3.0 协议同等开源**。
- **商业闭源授权（企业/SaaS/免开源义务）**：如企业、团队或个人希望将本项目用于闭源商业产品、商业化 SaaS 运营、企业内部定制集成且不希望受 AGPL-3.0 源码公开条款约束，或需要去除/定制品牌标识，**必须提前联系作者获取正式商业授权**：
  - GitHub 主页：[@briefness](https://github.com/briefness)
  - 授权咨询：可通过 [GitHub Issues](https://github.com/briefness/forgeflow/issues) 留言或直接联系作者。
